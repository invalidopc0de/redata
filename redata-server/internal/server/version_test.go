package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/invalidopc0de/redata-server/internal/buildinfo"
)

func TestVersionHandlerShape(t *testing.T) {
	h := VersionHandler(buildinfo.Info{
		Version: "dev",
		Commit:  "abc123",
		Branch:  "master",
		BuiltAt: "2026-12-12T00:00:00Z",
		Dirty:   true,
	})

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/version", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("content-type = %q, want application/json", ct)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q is not JSON: %v", rec.Body.String(), err)
	}
	if body["version"] != "dev" || body["commit"] != "abc123" ||
		body["branch"] != "master" || body["builtAt"] != "2026-12-12T00:00:00Z" ||
		body["dirty"] != true {
		t.Errorf("body = %v, want the full Info shape", body)
	}

	// The endpoint reports; it does not act.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/version", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST status = %d, want 405", rec.Code)
	}
}

func TestVersionRouteServesTheBuild(t *testing.T) {
	// The router mounts the endpoint (REQ-ops.version). The test binary
	// carries no stamps, so the buildinfo falls back to its startup git
	// lookup — inside the repository the commit and branch come back.
	router := newTestRouter(t, "", "")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/version", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body struct {
		Version string `json:"version"`
		Commit  string `json:"commit"`
		Branch  string `json:"branch"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q: %v", rec.Body.String(), err)
	}
	if body.Version == "" || body.Commit == "" || body.Branch == "" {
		t.Errorf("version/commit/branch = %q/%q/%q, want all filled",
			body.Version, body.Commit, body.Branch)
	}
}
