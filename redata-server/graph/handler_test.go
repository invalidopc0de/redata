package graph

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/99designs/gqlgen/graphql/handler"
	"github.com/99designs/gqlgen/graphql/handler/transport"
	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/auth"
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
	// The wall puts the subject on the request context; these tests drive
	// the handler directly, so they inject the exempt bootstrap subject —
	// the enforcement pins live in resolver_test.go with fake role stores.
	req = req.WithContext(auth.WithSubject(req.Context(), auth.BootstrapSubject))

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

func TestRunChannelMetadataOverGraphQL(t *testing.T) {
	channels := &fakeChannelStore{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, &fakeSeriesReader{})
	runID, _ := tsChannelFixture(r)
	// A channel declaring an enum label map (the round-2 follow-up's
	// shape): the wire carries the declared object verbatim.
	cs := r.ChannelStore.(*fakeChannelStore)
	cs.byRun[runID][0].Metadata = []byte(`{"enum_map":{"0":"PAD_HOLD","1":"IGNITION"}}`)

	data := execGraphQL(t, r, `{ runChannels(runId: "`+runID.String()+`") { name metadata } }`)
	list := data["runChannels"].([]any)
	if len(list) != 1 {
		t.Fatalf("runChannels = %v, want 1 channel", list)
	}
	item := list[0].(map[string]any)
	if item["metadata"] != `{"enum_map":{"0":"PAD_HOLD","1":"IGNITION"}}` {
		t.Errorf("metadata = %v, want the declared object verbatim", item["metadata"])
	}
}

func TestTimeseriesQueriesOverGraphQL(t *testing.T) {
	channels := &fakeChannelStore{}
	reader := &fakeSeriesReader{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
	runID, ch := tsChannelFixture(r)

	// runChannels returns the channel with its display metadata — and, per
	// design D6, its qualified identity and stream (non-null on the wire).
	data := execGraphQL(t, r, `{ runChannels(runId: "`+runID.String()+`") {
		id name unit sourceColumn rowCount tsMin createdAt qualifiedName metadata stream { label channelCount }
	} }`)
	list := data["runChannels"].([]any)
	if len(list) != 1 {
		t.Fatalf("runChannels = %v, want 1 channel", list)
	}
	item := list[0].(map[string]any)
	if item["name"] != "thrust" || item["unit"] != "lbf" || item["sourceColumn"] != "thrust [lbf]" {
		t.Errorf("channel = %v", item)
	}
	if item["rowCount"].(float64) != 1234 {
		t.Errorf("rowCount = %v, want 1234", item["rowCount"])
	}
	if item["tsMin"] != nil {
		t.Errorf("tsMin = %v, want null (not set on the fixture)", item["tsMin"])
	}
	if item["metadata"] != "{}" {
		t.Errorf("metadata = %v, want {} (the fixture declares none — the floor)", item["metadata"])
	}
	if item["qualifiedName"] != "thrust" {
		t.Errorf("qualifiedName = %v, want the implicit stream's bare name", item["qualifiedName"])
	}
	stream := item["stream"].(map[string]any)
	if stream["label"] != "" || stream["channelCount"].(float64) != 1 {
		t.Errorf("stream = %v, want the implicit stream with count 1", stream)
	}

	// runStreams serves the tree's stream level (design D6): the run's
	// streams with their counts and the parent run stamped; the streamId
	// filter is the tree's per-stream lazy load.
	data = execGraphQL(t, r, `{ runStreams(runId: "`+runID.String()+`") {
		id label channelCount run { name }
	} }`)
	streams := data["runStreams"].([]any)
	if len(streams) != 1 {
		t.Fatalf("runStreams = %v, want the fixture's implicit stream", streams)
	}
	s0 := streams[0].(map[string]any)
	if s0["label"] != "" || s0["channelCount"].(float64) != 1 {
		t.Errorf("stream = %v, want implicit with count 1", s0)
	}
	if s0["run"].(map[string]any)["name"] != "run" {
		t.Errorf("stream.run = %v, want the fixture run stamped", s0["run"])
	}
	data = execGraphQL(t, r, `{ runChannels(runId: "`+runID.String()+`", streamId: "`+ch.StreamID.String()+`") {
		qualifiedName
	} }`)
	if filtered := data["runChannels"].([]any); len(filtered) != 1 {
		t.Errorf("runChannels(streamId) = %v, want the stream's channel", filtered)
	}

	// ingestJobs for the same run serializes as [] when empty.
	data = execGraphQL(t, r, `{ ingestJobs(runId: "`+runID.String()+`") { id status } }`)
	if jobs := data["ingestJobs"].([]any); len(jobs) != 0 {
		t.Errorf("ingestJobs = %v, want []", jobs)
	}

	// ingestJob on an unknown id is null, not an error.
	data = execGraphQL(t, r, `{ ingestJob(id: "`+uuid.New().String()+`") { id } }`)
	if data["ingestJob"] != nil {
		t.Errorf("ingestJob(unknown) = %v, want null", data["ingestJob"])
	}

	// series returns the dense grid; gaps serialize as null values. The
	// channel carries its D6 identity over the wire too, the additive
	// envelope fields (plot-resolution D4) come back beside the avg, and
	// the exact-integer axis (timestamp-precision D4) rides beside the
	// epoch-seconds one.
	reader.rows = [][]any{{ch.ID.String(), 0.0, 5.0, 7.5, 9.0}}
	from := time.Unix(0, 0).UTC().Format(time.RFC3339)
	to := time.Unix(10, 0).UTC().Format(time.RFC3339)
	data = execGraphQL(t, r, `{ series(input: {channelIds: ["`+ch.ID.String()+`"], from: "`+from+`", to: "`+to+`"}) {
		channel { id name qualifiedName stream { label } }
		timestamps
		timestampsUs
		values
		valuesMin
		valuesMax
	} }`)
	series := data["series"].([]any)
	if len(series) != 1 {
		t.Fatalf("series = %v, want 1", series)
	}
	s := series[0].(map[string]any)
	sc := s["channel"].(map[string]any)
	if sc["name"] != "thrust" {
		t.Errorf("series channel = %v", sc)
	}
	if sc["qualifiedName"] != "thrust" || sc["stream"].(map[string]any)["label"] != "" {
		t.Errorf("series channel identity = %v, want the implicit stream's bare name", sc)
	}
	stamps := s["timestamps"].([]any)
	stampsUs := s["timestampsUs"].([]any)
	vals := s["values"].([]any)
	mins := s["valuesMin"].([]any)
	maxs := s["valuesMax"].([]any)
	// 10s span, default buckets (1200) -> 8334 us width -> 1200 grid points.
	if len(stamps) != 1200 || len(vals) != 1200 || len(mins) != 1200 || len(maxs) != 1200 {
		t.Fatalf("grid = %d/%d/%d/%d, want 1200/1200/1200/1200",
			len(stamps), len(vals), len(mins), len(maxs))
	}
	if len(stampsUs) != 1200 {
		t.Fatalf("timestampsUs = %d, want 1200", len(stampsUs))
	}
	// The epoch anchor renders exactly on both axes; the seconds axis is
	// the integer axis divided by 10^6.
	if stampsUs[0].(float64) != 0 {
		t.Errorf("timestampsUs[0] = %v, want 0", stampsUs[0])
	}
	if stampsUs[1].(float64) != 8334 {
		t.Errorf("timestampsUs[1] = %v, want 8334", stampsUs[1])
	}
	if d := stamps[1].(float64)*1e6 - stampsUs[1].(float64); d < -1 || d > 1 {
		t.Errorf("timestamps[1]*1e6 = %v disagrees with timestampsUs[1] = %v",
			stamps[1].(float64)*1e6, stampsUs[1].(float64))
	}
	if vals[0].(float64) != 7.5 {
		t.Errorf("values[0] = %v, want 7.5", vals[0])
	}
	if mins[0].(float64) != 5.0 || maxs[0].(float64) != 9.0 {
		t.Errorf("envelope[0] = %v/%v, want 5/9", mins[0], maxs[0])
	}
	if vals[1] != nil || mins[1] != nil || maxs[1] != nil {
		t.Errorf("bucket 1 = %v/%v/%v, want null gaps in all arrays", vals[1], mins[1], maxs[1])
	}

	// The enum vocabulary and error paths survive the wire.
	srv := newErrorRecorder(t, r)
	msgs := srv(`query { runChannels(runId: "banana") { id } }`)
	if len(msgs) == 0 || !contains(msgs, "must be a UUID") {
		t.Errorf("runChannels(banana) = %v, want UUID error", msgs)
	}
	msgs = srv(`query { runChannels(runId: "` + uuid.New().String() + `") { id } }`)
	if len(msgs) == 0 || contains(msgs, "run not found") == false {
		t.Errorf("runChannels(unknown) = %v, want 'run not found'", msgs)
	}
	msgs = srv(`query { runStreams(runId: "` + uuid.New().String() + `") { id } }`)
	if len(msgs) == 0 || !contains(msgs, "run not found") {
		t.Errorf("runStreams(unknown) = %v, want 'run not found'", msgs)
	}
	msgs = srv(`query { runChannels(runId: "` + runID.String() + `", streamId: "banana") { id } }`)
	if len(msgs) == 0 || !contains(msgs, "must be a UUID") {
		t.Errorf("runChannels(bad streamId) = %v, want UUID error", msgs)
	}
}

func TestPlotSnapshotsOverGraphQL(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	_, ch := tsChannelFixture(r)
	snaps := r.SnapshotStore.(*fakeSnapshotStore)

	// Capture: the frozen definition comes back under a fresh code. The
	// zoom window rides alongside the queried range (D7 zoom refinement).
	// Timestamps are microsecond-precision RFC3339 (the replay-boundary
	// rendering — snapshotTimeLayout), so the echo is byte-identical to
	// the six-digit input the frontend sends.
	from := "2026-01-01T00:00:00.000000Z"
	to := "2026-01-01T01:00:00.000000Z"
	zoomFrom := "2026-01-01T00:10:00.000000Z"
	zoomTo := "2026-01-01T00:20:00.000000Z"
	data := execGraphQL(t, r, fmt.Sprintf(`mutation {
		createPlotSnapshot(input: {channelIds: ["%s"], from: "%s", to: "%s", buckets: 10, zoomFrom: "%s", zoomTo: "%s"}) {
			code createdAt from to buckets zoomFrom zoomTo
			channels { id name unit sourceColumn rowCount tsMin tsMax runId runName }
		}
	}`, ch.ID.String(), from, to, zoomFrom, zoomTo))
	snap := data["createPlotSnapshot"].(map[string]any)
	code := snap["code"].(string)
	if code == "" {
		t.Fatal("empty snapshot code")
	}
	if int(snap["buckets"].(float64)) != 10 {
		t.Errorf("buckets = %v, want 10", snap["buckets"])
	}
	if snap["from"] != from || snap["to"] != to {
		t.Errorf("range = (%v, %v), want (%s, %s)", snap["from"], snap["to"], from, to)
	}
	if snap["zoomFrom"] != zoomFrom || snap["zoomTo"] != zoomTo {
		t.Errorf("zoom = (%v, %v), want (%s, %s)", snap["zoomFrom"], snap["zoomTo"], zoomFrom, zoomTo)
	}
	channels := snap["channels"].([]any)
	if len(channels) != 1 {
		t.Fatalf("channels = %v, want 1", channels)
	}
	item := channels[0].(map[string]any)
	if item["id"] != ch.ID.String() || item["name"] != "thrust" || item["runName"] != "run" {
		t.Errorf("frozen channel = %v", item)
	}
	if item["unit"] != "lbf" || item["sourceColumn"] != "thrust [lbf]" {
		t.Errorf("frozen channel metadata = %v", item)
	}
	if item["rowCount"].(float64) != 1234 {
		t.Errorf("rowCount = %v, want 1234", item["rowCount"])
	}
	if item["tsMin"] != nil || item["tsMax"] != nil {
		t.Errorf("tsMin/tsMax = (%v, %v), want nulls (not set on the fixture)", item["tsMin"], item["tsMax"])
	}

	// The get round-trip returns the same definition, field for field.
	data = execGraphQL(t, r, fmt.Sprintf(`query { plotSnapshot(code: %q) {
		code from to buckets zoomFrom zoomTo
		channels { id name unit sourceColumn rowCount tsMin tsMax runId runName }
	} }`, code))
	got := data["plotSnapshot"].(map[string]any)
	if got["code"] != code || got["from"] != from || got["to"] != to ||
		int(got["buckets"].(float64)) != 10 {
		t.Errorf("plotSnapshot = %v, want the captured definition", got)
	}
	if got["zoomFrom"] != zoomFrom || got["zoomTo"] != zoomTo {
		t.Errorf("plotSnapshot zoom = (%v, %v), want (%s, %s)",
			got["zoomFrom"], got["zoomTo"], zoomFrom, zoomTo)
	}
	gotChannels := got["channels"].([]any)
	if len(gotChannels) != 1 {
		t.Fatalf("plotSnapshot channels = %v, want 1", gotChannels)
	}
	gotItem := gotChannels[0].(map[string]any)
	for _, key := range []string{"id", "name", "unit", "sourceColumn", "rowCount", "tsMin", "tsMax", "runId", "runName"} {
		if !reflect.DeepEqual(item[key], gotItem[key]) {
			t.Errorf("channel field %q: create %v vs get %v", key, item[key], gotItem[key])
		}
	}

	// Unknown codes are null results, not errors (query).
	data = execGraphQL(t, r, `query { plotSnapshot(code: "nosuchcode") { code } }`)
	if data["plotSnapshot"] != nil {
		t.Errorf("plotSnapshot(unknown) = %v, want null", data["plotSnapshot"])
	}

	// Error paths: unknown channel ids are named; nothing is stored.
	srv := newErrorRecorder(t, r)
	missingID := uuid.New().String()
	joined := strings.Join(srv(fmt.Sprintf(`mutation {
		createPlotSnapshot(input: {channelIds: ["%s", "%s"], from: "%s", to: "%s"}) { code }
	}`, ch.ID.String(), missingID, from, to)), "; ")
	if !strings.Contains(joined, "channel not found") || !strings.Contains(joined, missingID) {
		t.Errorf("unknown channel = %q, want the id named", joined)
	}
	joined = strings.Join(srv(fmt.Sprintf(`mutation {
		createPlotSnapshot(input: {channelIds: [], from: "%s", to: "%s"}) { code }
	}`, from, to)), "; ")
	if !strings.Contains(joined, "must not be empty") {
		t.Errorf("empty ids = %q, want empty-ids error", joined)
	}
	joined = strings.Join(srv(fmt.Sprintf(`mutation {
		createPlotSnapshot(input: {channelIds: ["%s"], from: "%s", to: "%s"}) { code }
	}`, ch.ID.String(), to, from)), "; ")
	if !strings.Contains(joined, "from must be before to") {
		t.Errorf("reversed range = %q, want range error", joined)
	}
	joined = strings.Join(srv(fmt.Sprintf(`mutation {
		createPlotSnapshot(input: {channelIds: ["%s"], from: "%s", to: "%s", zoomFrom: "%s"}) { code }
	}`, ch.ID.String(), from, to, "2026-01-01T00:10:00Z")), "; ")
	if !strings.Contains(joined, "set together") {
		t.Errorf("half-specified zoom = %q, want both-or-neither error", joined)
	}
	if len(snaps.snapshots) != 1 {
		t.Errorf("failed captures stored %d snapshots, want only the successful one", len(snaps.snapshots))
	}
}

// TestPlotSnapshotsSubSecondTimestamps is the directed fix for the
// round-3 deferred nit (Mark, 2026-12-06), extended to the microsecond
// wire: the replay-boundary timestamps render at the six-digit precision
// the plot queries at, so a captured sub-millisecond boundary survives
// store→GraphQL rendering unchanged — the recipient's re-query replays the
// same boundary the capturing user queried (a coarser rendering truncated
// it; at deep zoom the truncation spans the whole window).
func TestPlotSnapshotsSubSecondTimestamps(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	_, ch := tsChannelFixture(r)

	data := execGraphQL(t, r, fmt.Sprintf(`mutation {
		createPlotSnapshot(input: {channelIds: ["%s"], from: "2026-01-01T00:00:00.123456Z", to: "2026-01-01T01:00:00.456789Z", zoomFrom: "2026-01-01T00:10:00.789012Z", zoomTo: "2026-01-01T00:50:00Z"}) {
			code from to zoomFrom zoomTo createdAt
		}
	}`, ch.ID.String()))
	snap := data["createPlotSnapshot"].(map[string]any)

	// The echoed strings carry the captured microseconds exactly.
	if snap["from"] != "2026-01-01T00:00:00.123456Z" {
		t.Errorf("from = %v, want the .123456 boundary carried unchanged", snap["from"])
	}
	if snap["to"] != "2026-01-01T01:00:00.456789Z" {
		t.Errorf("to = %v, want the .456789 boundary carried unchanged", snap["to"])
	}
	if snap["zoomFrom"] != "2026-01-01T00:10:00.789012Z" {
		t.Errorf("zoomFrom = %v, want the .789012 boundary carried unchanged", snap["zoomFrom"])
	}
	// A whole-second input renders with explicit .000000 — the wire shape
	// is uniform (fixed six digits), and the echo stays byte-identical to
	// the microsecond-precision strings the frontend sends.
	if snap["zoomTo"] != "2026-01-01T00:50:00.000000Z" {
		t.Errorf("zoomTo = %v, want the .000000 rendering", snap["zoomTo"])
	}
	// Truncation, not rounding (CR-6-2): sub-microsecond input renders
	// with the fixed six digits TRUNCATED (.1239999 → .123999) — the echo
	// stays a string the frontend parses and sends back byte-identically.
	dataTrunc := execGraphQL(t, r, fmt.Sprintf(`mutation {
		createPlotSnapshot(input: {channelIds: ["%s"], from: "2026-01-01T00:00:00.1239999Z", to: "2026-01-01T01:00:00Z"}) {
			code from
		}
	}`, ch.ID.String()))
	snapTrunc := dataTrunc["createPlotSnapshot"].(map[string]any)
	if snapTrunc["from"] != "2026-01-01T00:00:00.123999Z" {
		t.Errorf("from = %v, want .1239999 truncated to .123999 (fixed six digits, truncating beyond µs)", snapTrunc["from"])
	}
	// createdAt keeps the second-precision display convention (a label,
	// not a replay parameter — the repo-wide convention for display
	// timestamps).
	createdAt, ok := snap["createdAt"].(string)
	if !ok {
		t.Fatalf("createdAt = %v, want a string", snap["createdAt"])
	}
	if _, err := time.Parse(time.RFC3339, createdAt); err != nil {
		t.Errorf("createdAt %q not RFC3339: %v", createdAt, err)
	}
	if strings.Contains(createdAt, ".") {
		t.Errorf("createdAt %q carries a fraction — the display convention is second precision", createdAt)
	}

	// The get path renders the same definition through the same converter.
	code := snap["code"].(string)
	data = execGraphQL(t, r, fmt.Sprintf(`query { plotSnapshot(code: %q) { from to zoomFrom zoomTo } }`, code))
	got := data["plotSnapshot"].(map[string]any)
	if got["from"] != "2026-01-01T00:00:00.123456Z" || got["to"] != "2026-01-01T01:00:00.456789Z" ||
		got["zoomFrom"] != "2026-01-01T00:10:00.789012Z" || got["zoomTo"] != "2026-01-01T00:50:00.000000Z" {
		t.Errorf("plotSnapshot = %v, want the sub-second boundaries carried unchanged", got)
	}
}

// newErrorRecorder returns a helper that posts queries expecting errors and
// collects their messages.
func newErrorRecorder(t *testing.T, r *Resolver) func(query string) []string {
	t.Helper()
	srv := handler.New(NewExecutableSchema(Config{Resolvers: r}))
	srv.AddTransport(transport.POST{})
	return func(query string) []string {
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
}

func contains(haystack []string, needle string) bool {
	for _, s := range haystack {
		if strings.Contains(s, needle) {
			return true
		}
	}
	return false
}

func TestRunChannelStatsAndBoundsOverGraphQL(t *testing.T) {
	channels := &fakeChannelStore{}
	reader := &fakeSeriesReader{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
	runID, _ := tsChannelFixture(r)

	// Give the fixture channel a microsecond-fractioned time range and a row count
	// the stats sampler can key on: 32 samples at 1 ms on a 0.5-value grid.
	tsMin := time.Date(2026, 6, 15, 8, 30, 15, 123456000, time.UTC)
	tsMax := tsMin.Add(31 * time.Millisecond)
	rowCount := int64(32)
	cs := r.ChannelStore.(*fakeChannelStore)
	stored := cs.byRun[runID][0]
	stored.TsMin = &tsMin
	stored.TsMax = &tsMax
	stored.RowCount = &rowCount
	cs.byRun[runID][0] = stored

	// The sampled rows: one window, stamps at the sample instants, values
	// cycling through 16 distinct grid levels.
	rows := make([][]any, 0, 32)
	for i := range 32 {
		rows = append(rows, []any{
			int64(0),
			tsMin.Add(time.Duration(i) * time.Millisecond).Format("2006-01-02 15:04:05.000000"),
			float64(i%16) * 0.5,
		})
	}
	reader.rows = rows

	data := execGraphQL(t, r, `{ runChannels(runId: "`+runID.String()+`") {
		id tsMin tsMax sampleRateHz deltaMeanNs deltaStddevNs quantizationStep
	} }`)
	items, ok := data["runChannels"].([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("runChannels = %v, want one channel", data["runChannels"])
	}
	item := items[0].(map[string]any)

	// Bounds render fixed-width with six fractional digits (the D6 wire
	// shape): the microsecond fraction survives, whole seconds carry .000000.
	if item["tsMin"] != "2026-06-15T08:30:15.123456Z" {
		t.Errorf("tsMin = %v, want the fixed six-digit microsecond rendering", item["tsMin"])
	}
	if item["tsMax"] != "2026-06-15T08:30:15.154456Z" {
		t.Errorf("tsMax = %v, want the fixed six-digit microsecond rendering", item["tsMax"])
	}

	// The stats fields carry the sampled estimates: a 1 kHz channel with
	// uniform 1 ms deltas (mean 1e6 ns, zero deviation) on a 0.5 grid.
	if item["sampleRateHz"] != float64(1000) {
		t.Errorf("sampleRateHz = %v, want 1000", item["sampleRateHz"])
	}
	if item["deltaMeanNs"] != float64(1e6) {
		t.Errorf("deltaMeanNs = %v, want 1e6", item["deltaMeanNs"])
	}
	if item["deltaStddevNs"] != float64(0) {
		t.Errorf("deltaStddevNs = %v, want 0", item["deltaStddevNs"])
	}
	if item["quantizationStep"] != float64(0.5) {
		t.Errorf("quantizationStep = %v, want 0.5", item["quantizationStep"])
	}
}

func TestRunChannelStatsNilService(t *testing.T) {
	// A server without a timeseries backend reports the stats fields as
	// null — additive decoration on channel listings, never a failure.
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	r.Stats = nil
	runID, _ := tsChannelFixture(r)

	data := execGraphQL(t, r, `{ runChannels(runId: "`+runID.String()+`") {
		id sampleRateHz deltaMeanNs deltaStddevNs quantizationStep
	} }`)
	items := data["runChannels"].([]any)
	item := items[0].(map[string]any)
	for _, key := range []string{"sampleRateHz", "deltaMeanNs", "deltaStddevNs", "quantizationStep"} {
		if item[key] != nil {
			t.Errorf("%s = %v, want null without a stats service", key, item[key])
		}
	}
}
