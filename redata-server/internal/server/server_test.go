package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func stub(marker string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(marker))
	})
}

func newTestRouter(t *testing.T, staticDir string) http.Handler {
	t.Helper()
	return NewRouter(stub("GRAPHQL"), stub("PLAYGROUND"), stub("UPLOAD"), staticDir)
}

// TestUploadRouteMounted checks the timeseries upload endpoint is wired
// into the mux ahead of the SPA fallback.
func TestUploadRouteMounted(t *testing.T) {
	h := newTestRouter(t, "")

	req := httptest.NewRequest(http.MethodPost, "/api/v1/runs/abc-123/timeseries", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != "UPLOAD" {
		t.Errorf("POST /api/v1/runs/{id}/timeseries = %d %q, want the upload handler",
			w.Code, w.Body.String())
	}
}

func get(t *testing.T, h http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestRoutesGraphQLAndPlayground(t *testing.T) {
	h := newTestRouter(t, "")

	if body := get(t, h, "/query").Body.String(); body != "GRAPHQL" {
		t.Errorf("/query = %q, want GRAPHQL", body)
	}
	if body := get(t, h, "/playground").Body.String(); body != "PLAYGROUND" {
		t.Errorf("/playground = %q, want PLAYGROUND", body)
	}
}

func TestPlaygroundFallbackWithoutStaticDir(t *testing.T) {
	for _, dir := range []string{"", filepath.Join(t.TempDir(), "missing")} {
		h := newTestRouter(t, dir)
		if body := get(t, h, "/").Body.String(); body != "PLAYGROUND" {
			t.Errorf("staticDir=%q: / = %q, want PLAYGROUND", dir, body)
		}
		if body := get(t, h, "/run/123").Body.String(); body != "PLAYGROUND" {
			t.Errorf("staticDir=%q: /run/123 = %q, want PLAYGROUND", dir, body)
		}
	}
}

func TestStaticServingWithSPAFallback(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", "<html>SPA</html>")
	write("assets/app.js", "console.log(1);")

	h := newTestRouter(t, dir)

	tests := []struct {
		path string
		want string
	}{
		{"/", "<html>SPA</html>"},
		{"/assets/app.js", "console.log(1);"},
		// Client-side routes and unknown paths fall back to the entrypoint.
		{"/run/123", "<html>SPA</html>"},
		{"/nope.js", "<html>SPA</html>"},
		// Directories are never listed.
		{"/assets", "<html>SPA</html>"},
	}
	for _, tt := range tests {
		w := get(t, h, tt.path)
		if w.Body.String() != tt.want {
			t.Errorf("GET %s = %q, want %q", tt.path, w.Body.String(), tt.want)
		}
	}

	// The SPA entry point must not be cached; assets keep FileServer's
	// default handling.
	if w := get(t, h, "/run/123"); w.Header().Get("Cache-Control") != "no-cache" {
		t.Errorf("fallback Cache-Control = %q, want no-cache", w.Header().Get("Cache-Control"))
	}
}

func TestStaticWithoutIndexServesFilesOnly(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "app.js"), []byte("js"), 0o644); err != nil {
		t.Fatal(err)
	}

	h := newTestRouter(t, dir)
	if body := get(t, h, "/app.js").Body.String(); body != "js" {
		t.Errorf("/app.js = %q, want js", body)
	}
	// No index.html to fall back to: a miss 404s instead of masking the
	// broken build.
	if w := get(t, h, "/whatever"); w.Code != http.StatusNotFound {
		t.Errorf("GET /whatever = %d, want 404", w.Code)
	}
}

func TestSPAFallbackPicksUpIndexChanged(t *testing.T) {
	// Regression: the handler used to snapshot index.html at construction,
	// so a frontend rebuild (new bundle hashes) left a running server
	// serving a stale entry point that referenced deleted chunks.
	dir := t.TempDir()
	index := filepath.Join(dir, "index.html")
	write := func(content string) {
		t.Helper()
		if err := os.WriteFile(index, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("FIRST")

	h := spaHandler(dir)

	if body := get(t, h, "/deep/link").Body.String(); body != "FIRST" {
		t.Fatalf("fallback = %q, want FIRST", body)
	}

	// Simulate a rebuild replacing the entry point mid-flight.
	write("SECOND")
	if body := get(t, h, "/deep/link").Body.String(); body != "SECOND" {
		t.Fatalf("fallback after rebuild = %q, want SECOND", body)
	}

	// The root path serves the entry point too (dir → fallback).
	if body := get(t, h, "/").Body.String(); body != "SECOND" {
		t.Fatalf("root = %q, want SECOND", body)
	}
}

func TestPathTraversalFallsBackInsideStaticDir(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("SPA"), 0o644); err != nil {
		t.Fatal(err)
	}
	// A file outside the static dir that must never be reachable.
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("SECRET"), 0o644); err != nil {
		t.Fatal(err)
	}

	h := spaHandler(dir)
	for _, path := range []string{"/../../secret.txt", "/..%2fsecret.txt", "/../" + filepath.Base(outside)} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if body := w.Body.String(); body != "SPA" {
			t.Errorf("GET %s = %q, want SPA fallback", path, body)
		}
	}
}
