// Package server wires reData's HTTP surface: the GraphQL endpoint, the
// playground, and the built frontend with single-page-app fallback.
package server

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/invalidopc0de/redata-server/internal/buildinfo"
)

// NewRouter builds the server's HTTP handler:
//
//   - graphql is served at /query
//   - playground is served at /playground
//   - upload serves POST /api/v1/runs/{runId}/timeseries (the timeseries
//     slice; pass ingest.UnavailableHandler when timeseries is unconfigured
//     so the endpoint answers 503 with the reason instead of falling
//     through to the SPA)
//   - artifacts serves the artifacts slice's REST surface (artifacts
//     design D2): POST /api/v1/artifacts/{runId} (multipart upload),
//     GET /api/v1/artifacts/{id} (streaming download), and
//     DELETE /api/v1/artifacts/{id}; pass artifacts.UnavailableHandler
//     when the object store is unconfigured
//   - GET /api/v1/version reports the running build's identity
//     (REQ-ops.version) — behind the wall with the rest of the API
//   - docsDir, when set and a directory, is served at /docs: the Docusaurus
//     build ships inside the image (REDATA_DOCS_DIR), same-origin with the
//     app. It is a separate static app, not part of the SPA: unknown paths
//     get the build's 404 page, never the SPA fallback.
//   - if staticDir exists and is a directory, it is served at / with SPA
//     fallback (unknown paths return index.html so client-side routes like
//     /run/123 survive a hard reload); otherwise / serves the playground,
//     so a local `go run` without a frontend build still has a browsable
//     entry point.
func NewRouter(graphql, playground, upload, artifacts http.Handler, staticDir, docsDir string) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/query", graphql)
	mux.Handle("/playground", playground)
	mux.Handle("POST /api/v1/runs/{runId}/timeseries", upload)
	// The artifacts REST surface (the handler dispatches on method): the
	// /api/ prefix is what the wall answers with 401 instead of the login
	// redirect, so anonymous calls get the API's refusal.
	mux.Handle("POST /api/v1/artifacts/{runId}", artifacts)
	mux.Handle("GET /api/v1/artifacts/{id}", artifacts)
	mux.Handle("DELETE /api/v1/artifacts/{id}", artifacts)
	// The version endpoint (REQ-ops.version): the build identity resolves
	// once, at router construction — a dev run's startup git lookup happens
	// here and caches for the server's life.
	mux.Handle("GET /api/v1/version", VersionHandler(buildinfo.Resolve()))

	if docsDir != "" && isDir(docsDir) {
		// The bare /docs redirects into the mount, so the docs app's own
		// relative links never resolve against the SPA root.
		mux.Handle("/docs", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/docs/", http.StatusMovedPermanently)
		}))
		mux.Handle("/docs/", docsHandler(docsDir))
	}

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

// docsHandler serves the Docusaurus build under dir at /docs/. Page routes
// resolve as <path>/index.html — Docusaurus emits directory-shaped pages
// with clean URLs (the sitemap lists /docs/api/mutations; the file is
// api/mutations/index.html) — while real files (hashed assets) serve
// directly. Unknown paths get the build's 404 page with a 404 status,
// never the SPA fallback: the docs are a separate app mounted under /docs.
//
// Paths resolve per request, like the SPA entry point, so a docs rebuild
// is picked up without a restart. Clean+Join keep the resolution inside
// dir: Clean collapses any ".." segments (and drops leading ones on an
// absolute path), so no request can escape the mount.
func docsHandler(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/docs")
		for _, candidate := range []string{rel, rel + "/index.html", rel + ".html"} {
			clean := filepath.Clean(candidate)
			full := filepath.Join(dir, clean)
			if fi, err := os.Stat(full); err != nil || fi.IsDir() {
				continue
			}
			// Directory-shaped pages (Docusaurus emits <page>/index.html)
			// are served by pointing the FileServer at the directory with
			// a trailing slash — it finds and serves the index itself.
			// Rewriting to the literal ".../index.html" path would trip
			// FileServer's canonicalization, which 301s any path ending
			// in "/index.html" to "./" (an endless loop under this
			// mount).
			if strings.HasSuffix(clean, "/index.html") {
				clean = strings.TrimSuffix(clean, "/index.html")
				if clean == "" {
					clean = "/"
				} else {
					clean += "/"
				}
			}
			// Serve through the FileServer (content types, ranges,
			// conditional requests) with the resolved path; drop the
			// stale escape encoding so it keys off the new Path.
			r2 := r.Clone(r.Context())
			r2.URL.Path = filepath.ToSlash(clean)
			r2.URL.RawPath = ""
			files.ServeHTTP(w, r2)
			return
		}

		// The build's 404 page, read per request; a plain 404 when the
		// build somehow lacks it.
		if page, err := os.ReadFile(filepath.Join(dir, "404.html")); err == nil {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write(page)
			return
		}
		http.NotFound(w, r)
	})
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
