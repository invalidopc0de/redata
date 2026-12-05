package graph

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/99designs/gqlgen/graphql/handler/transport"
)

// These tests drive the real gqlgen handler over the fake stores: the full
// schema → resolver → model → JSON path, with no database required. They
// catch wiring mistakes (model/tag mismatches, non-null list serialization)
// that unit tests of individual resolvers cannot.

func execGraphQL(t *testing.T, r *Resolver, query string) map[string]any {
	t.Helper()

	srv := handler.New(NewExecutableSchema(Config{Resolvers: r}))
	srv.AddTransport(transport.POST{})
	body, err := json.Marshal(map[string]string{"query": query})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/query", strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")

	w := httptest.NewRecorder()
	srv.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("HTTP %d: %s", w.Code, w.Body.String())
	}

	var envelope struct {
		Data   map[string]any `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decoding response %q: %v", w.Body.String(), err)
	}
	if len(envelope.Errors) > 0 {
		t.Fatalf("GraphQL errors: %v", envelope.Errors)
	}
	return envelope.Data
}

func TestFullRunLifecycleOverGraphQL(t *testing.T) {
	props := &fakeProps{}
	runs := &fakeRuns{props: props}
	r := newTestResolver(&fakeSystems{}, runs, props)

	// 1. Create a system.
	data := execGraphQL(t, r, `mutation {
		createSystem(input: {name: "Zephyr engine stand"}) { id name }
	}`)
	sysID := data["createSystem"].(map[string]any)["id"].(string)
	if sysID == "" {
		t.Fatal("empty system id")
	}

	// 2. Create a run attached to that system.
	data = execGraphQL(t, r, fmt.Sprintf(`mutation {
		createRun(input: {name: "hot fire #7", systemId: %q}) {
			id name createdAt updatedAt
			system { id name }
			properties { id name value }
		}
	}`, sysID))
	run := data["createRun"].(map[string]any)
	runID := run["id"].(string)
	if run["system"].(map[string]any)["name"] != "fake system" {
		t.Errorf("created run system = %v", run["system"])
	}
	createdProps := run["properties"].([]any)
	if len(createdProps) != 0 {
		t.Errorf("new run properties = %v, want []", createdProps)
	}

	// 3. Set two properties (upsert), then query the run back.
	execGraphQL(t, r, fmt.Sprintf(`mutation {
		setRunProperty(input: {runId: %q, name: "thrust", value: "12k lbf"}) { id name value }
	}`, runID))
	execGraphQL(t, r, fmt.Sprintf(`mutation {
		setRunProperty(input: {runId: %q, name: "thrust", value: "13k lbf"}) { id name value }
	}`, runID))

	data = execGraphQL(t, r, fmt.Sprintf(`query {
		run(id: %q) {
			id name
			system { name }
			properties { name value }
		}
	}`, runID))
	gotRun := data["run"].(map[string]any)
	gotProps := gotRun["properties"].([]any)
	if len(gotProps) != 1 {
		t.Fatalf("after upsert, properties = %v, want exactly 1", gotProps)
	}
	if gotProps[0].(map[string]any)["value"] != "13k lbf" {
		t.Errorf("upserted value = %v", gotProps[0])
	}

	// 4. The runs list sees it too, newest first.
	data = execGraphQL(t, r, `{ runs(limit: 10) { id name } }`)
	runList := data["runs"].([]any)
	if len(runList) != 1 || runList[0].(map[string]any)["id"] != runID {
		t.Errorf("runs list = %v", runList)
	}

	// 5. Rename, then delete.
	execGraphQL(t, r, fmt.Sprintf(`mutation {
		updateRun(input: {id: %q, name: "hot fire #7 (rerun)"}) { id name }
	}`, runID))
	data = execGraphQL(t, r, fmt.Sprintf(`mutation { deleteRun(id: %q) }`, runID))
	if data["deleteRun"] != true {
		t.Errorf("deleteRun = %v", data["deleteRun"])
	}

	// 6. Deleted run is null; its properties are gone.
	data = execGraphQL(t, r, fmt.Sprintf(`query { run(id: %q) { id } }`, runID))
	if data["run"] != nil {
		t.Errorf("run after delete = %v, want null", data["run"])
	}
	data = execGraphQL(t, r, fmt.Sprintf(`query { runProperties(runId: %q) { id } }`, runID))
	if len(data["runProperties"].([]any)) != 0 {
		t.Errorf("properties survived run deletion: %v", data["runProperties"])
	}
}

func TestGraphQLValidationAndNotFoundErrors(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})

	srv := handler.New(NewExecutableSchema(Config{Resolvers: r}))
	srv.AddTransport(transport.POST{})
	post := func(query string) []string {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"query": query})
		req := httptest.NewRequest("POST", "/query", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, req)
		var envelope struct {
			Errors []struct {
				Message string `json:"message"`
			} `json:"errors"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
			t.Fatalf("decoding %q: %v", w.Body.String(), err)
		}
		var msgs []string
		for _, e := range envelope.Errors {
			msgs = append(msgs, e.Message)
		}
		return msgs
	}

	missing := strings.Join(post(`mutation { updateRun(input: {id: "00000000-0000-0000-0000-000000000000", name: "x"}) { id } }`), "; ")
	if !strings.Contains(missing, "run not found") {
		t.Errorf("updateRun missing = %q, want 'run not found'", missing)
	}

	badID := strings.Join(post(`query { run(id: "banana") { id } }`), "; ")
	if !strings.Contains(badID, "must be a UUID") {
		t.Errorf("run(banana) = %q, want UUID validation error", badID)
	}

	emptyName := strings.Join(post(`mutation { createRun(input: {name: "  "}) { id } }`), "; ")
	if !strings.Contains(emptyName, "must not be empty") {
		t.Errorf("createRun(empty) = %q, want empty-name error", emptyName)
	}
}
