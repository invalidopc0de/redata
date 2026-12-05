// Package server wires reData's HTTP surface: the GraphQL endpoint, the
// playground, and the built frontend with single-page-app fallback.
package server

import (
	"net/http"
	"os"
	"path/filepath"
)

// NewRouter builds the server's HTTP handler:
//
//   - graphql is served at /query
//   - playground is served at /playground
//   - upload serves POST /api/v1/runs/{runId}/timeseries (the timeseries
//     slice; pass ingest.UnavailableHandler when timeseries is unconfigured
//     so the endpoint answers 503 with the reason instead of falling
//     through to the SPA)
//   - if staticDir exists and is a directory, it is served at / with SPA
//     fallback (unknown paths return index.html so client-side routes like
//     /run/123 survive a hard reload); otherwise / serves the playground,
//     so a local `go run` without a frontend build still has a browsable
//     entry point.
func NewRouter(graphql, playground, upload http.Handler, staticDir string) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/query", graphql)
	mux.Handle("/playground", playground)
	mux.Handle("POST /api/v1/runs/{runId}/timeseries", upload)

	if staticDir != "" && isDir(staticDir) {
		mux.Handle("/", spaHandler(staticDir))
	} else {
		mux.Handle("/", playground)
	}
	return mux
}

func isDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}

// spaHandler serves files under dir. Requests that do not match a regular
// file fall back to index.html; directories are never listed.
func spaHandler(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Clean makes the path absolute and drops any ".." segments, so the
		// join can never escape dir; anything that is not a regular file
		// (missing, or a directory) gets the SPA entry point.
		full := filepath.Join(dir, filepath.Clean(r.URL.Path))
		if fi, err := os.Stat(full); err == nil && !fi.IsDir() {
			files.ServeHTTP(w, r)
			return
		}

		// Read the entry point per request, never at construction time:
		// a long-running dev server must pick up frontend rebuilds (new
		// bundle hashes) without a restart.
		index, err := os.ReadFile(filepath.Join(dir, "index.html"))
		if err != nil {
			http.NotFound(w, r)
			return
		}

		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		// The entry point must not be cached, or deep links would serve a
		// stale bundle after a deploy.
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(index)
	})
}
