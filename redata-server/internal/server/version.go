package server

import (
	"encoding/json"
	"net/http"

	"github.com/invalidopc0de/redata-server/internal/buildinfo"
)

// VersionHandler serves GET /api/v1/version (REQ-ops.version): the running
// build's identity — version, commit, branch, builtAt, dirty. The /api/
// prefix puts it behind the wall like the rest of the API surface:
// anonymous callers get the wall's 401, and the handler itself only ever
// answers an authenticated caller. Other methods get a 405 — the endpoint
// reports, it does not act.
func VersionHandler(info buildinfo.Info) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		body, err := json.Marshal(info)
		if err != nil {
			// The payload is strings and a bool; a marshal failure here is
			// a programming error, not a runtime condition.
			http.Error(w, "internal error", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(body)
	})
}
