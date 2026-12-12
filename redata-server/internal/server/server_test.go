package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func stub(marker string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(marker))
	})
}

func newTestRouter(t *testing.T, staticDir, docsDir string) http.Handler {
	t.Helper()
	return NewRouter(stub("GRAPHQL"), stub("PLAYGROUND"), stub("UPLOAD"), stub("ARTIFACTS"), staticDir, docsDir)
}

// TestUploadRouteMounted checks the timeseries upload endpoint is wired
// into the mux ahead of the SPA fallback.
func TestUploadRouteMounted(t *testing.T) {
	h := newTestRouter(t, "", "")

	req := httptest.NewRequest(http.MethodPost, "/api/v1/runs/abc-123/timeseries", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != "UPLOAD" {
		t.Errorf("POST /api/v1/runs/{id}/timeseries = %d %q, want the upload handler",
			w.Code, w.Body.String())
	}
}

// TestArtifactsRoutesMounted checks the artifacts REST surface (artifacts
// design D2) is wired into the mux ahead of the SPA fallback: upload,
// download, and delete all reach the artifacts handler.
func TestArtifactsRoutesMounted(t *testing.T) {
	h := newTestRouter(t, "", "")

	cases := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/artifacts/run-1"},
		{http.MethodGet, "/api/v1/artifacts/art-1"},
		{http.MethodDelete, "/api/v1/artifacts/art-1"},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusOK || w.Body.String() != "ARTIFACTS" {
			t.Errorf("%s %s = %d %q, want the artifacts handler",
				tc.method, tc.path, w.Code, w.Body.String())
		}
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
	h := newTestRouter(t, "", "")

	if body := get(t, h, "/query").Body.String(); body != "GRAPHQL" {
		t.Errorf("/query = %q, want GRAPHQL", body)
	}
	if body := get(t, h, "/playground").Body.String(); body != "PLAYGROUND" {
		t.Errorf("/playground = %q, want PLAYGROUND", body)
	}
}

func TestPlaygroundFallbackWithoutStaticDir(t *testing.T) {
	for _, dir := range []string{"", filepath.Join(t.TempDir(), "missing")} {
		h := newTestRouter(t, dir, "")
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

	h := newTestRouter(t, dir, "")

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

	h := newTestRouter(t, dir, "")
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

// writeTree lays out a mini docs build the way Docusaurus emits it: a
// root landing, directory-shaped pages, hashed assets, and a 404 page.
func writeTree(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestDocsServedAtDocsPrefix(t *testing.T) {
	static := t.TempDir()
	writeTree(t, static, map[string]string{"index.html": "<html>SPA</html>"})
	docs := t.TempDir()
	writeTree(t, docs, map[string]string{
		"index.html":                       "<html>DOCS ROOT</html>",
		"guide/index.html":                 "<html>GUIDE</html>",
		"guide/getting-started/index.html": "<html>GETTING STARTED</html>",
		"assets/app.js":                    "asset",
		"404.html":                         "<html>DOCS 404</html>",
	})

	h := newTestRouter(t, static, docs)

	tests := []struct {
		path string
		code int
		want string
	}{
		{"/docs/", http.StatusOK, "<html>DOCS ROOT</html>"},
		// Clean URLs resolve through the directory index — the shape
		// Docusaurus emits and the sitemap lists.
		{"/docs/guide", http.StatusOK, "<html>GUIDE</html>"},
		{"/docs/guide/", http.StatusOK, "<html>GUIDE</html>"},
		{"/docs/guide/getting-started", http.StatusOK, "<html>GETTING STARTED</html>"},
		{"/docs/assets/app.js", http.StatusOK, "asset"},
		// Unknown paths get the build's 404 page with a 404 status —
		// never the SPA fallback, which would render the app shell at
		// a docs URL.
		{"/docs/nope", http.StatusNotFound, "<html>DOCS 404</html>"},
		{"/docs/guide/missing", http.StatusNotFound, "<html>DOCS 404</html>"},
		// The docs mount does not leak into the SPA root.
		{"/", http.StatusOK, "<html>SPA</html>"},
		{"/run/123", http.StatusOK, "<html>SPA</html>"},
	}
	for _, tt := range tests {
		w := get(t, h, tt.path)
		if w.Code != tt.code || w.Body.String() != tt.want {
			t.Errorf("GET %s = %d %q, want %d %q", tt.path, w.Code, w.Body.String(), tt.code, tt.want)
		}
	}
}

func TestDocsBarePrefixRedirects(t *testing.T) {
	docs := t.TempDir()
	writeTree(t, docs, map[string]string{"index.html": "<html>DOCS ROOT</html>"})

	h := newTestRouter(t, "", docs)
	w := get(t, h, "/docs")
	if w.Code != http.StatusMovedPermanently {
		t.Errorf("GET /docs = %d, want 301", w.Code)
	}
	if loc := w.Header().Get("Location"); loc != "/docs/" {
		t.Errorf("GET /docs Location = %q, want /docs/", loc)
	}
}

func TestDocsUnmountedWithoutDir(t *testing.T) {
	// No docs dir: /docs/* is not a docs mount — it falls through to
	// whatever else is registered (here: the SPA fallback).
	static := t.TempDir()
	writeTree(t, static, map[string]string{"index.html": "<html>SPA</html>"})
	h := newTestRouter(t, static, "")
	if body := get(t, h, "/docs/").Body.String(); body != "<html>SPA</html>" {
		t.Errorf("GET /docs/ = %q, want the SPA fallback", body)
	}

	h = newTestRouter(t, "", "")
	if body := get(t, h, "/docs/").Body.String(); body != "PLAYGROUND" {
		t.Errorf("GET /docs/ without static dir = %q, want PLAYGROUND", body)
	}
}

func TestDocsPathTraversalStaysInsideMount(t *testing.T) {
	docs := t.TempDir()
	writeTree(t, docs, map[string]string{
		"index.html": "<html>DOCS ROOT</html>",
		"404.html":   "<html>DOCS 404</html>",
	})
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("SECRET"), 0o644); err != nil {
		t.Fatal(err)
	}

	h := docsHandler(docs)
	for _, path := range []string{
		"/docs/../../secret.txt",
		"/docs/..%2fsecret.txt",
		"/docs/" + filepath.Clean("/../") + filepath.Base(outside),
	} {
		w := get(t, h, path)
		if strings.Contains(w.Body.String(), "SECRET") {
			t.Errorf("GET %s leaked a file outside the docs mount", path)
		}
		if w.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", path, w.Code)
		}
	}
}
