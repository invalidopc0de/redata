package auth

import (
	"context"
	"crypto/subtle"
	"log"
	"net/http"
	"net/url"
	"strings"
)

// The login wall (auth design: "Sessions and the wall"): every app route
// and the GraphQL endpoint requires a valid session. Unauthenticated UI
// navigation redirects to /login remembering the target; API requests get
// 401. The docs and the static assets stay public (delegated — they carry
// no run data), and the login page itself is the wall's landing, so it is
// public too. Snapshot routes sit BEHIND the wall like every other app
// route: a recipient logs in like everyone else.
//
// The bearer path (auth design: "API tokens") sits alongside the session
// cookie: `Authorization: Bearer <token>` resolves against the tokens
// table (sha256 at rest), and the dev stack's REDATA_BOOTSTRAP_TOKEN —
// when configured — authenticates as the bootstrap subject. No scopes in
// v1: a token is the user's full access.

// Mount wires the auth routes and puts the wall in front of the
// application router.
func Mount(s *Service, app http.Handler) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/auth/login", s.Login)
	mux.HandleFunc("/auth/callback", s.Callback)
	mux.HandleFunc("/auth/logout", s.Logout)
	// The back-channel logout endpoint lives on the edge, outside the
	// wall: Keycloak reaches it server-to-server and can carry no session
	// (or bearer) of reData's — the logout token's realm-key signature is
	// its credential.
	mux.HandleFunc("/auth/backchannel/logout", s.BackChannelLogout)
	mux.Handle("/", s.Wall(app))
	return mux
}

// Wall is the enforcement: a valid session or bearer token passes through
// (with the subject on the context, for the commits that read it); an
// anonymous API call gets 401; an anonymous page navigation gets the
// login redirect. The admin surface (/admin) sits behind the wall AND
// its instance-admin gate: the nav tab renders for instance admins only,
// and the wall rejects the path for everyone else.
func (s *Service) Wall(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if publicPath(path) {
			next.ServeHTTP(w, r)
			return
		}
		if subject, ok := s.requestSubject(r); ok {
			if isAdminPath(path) && !s.isAdminSubject(r, subject) {
				// Authenticated but not an instance admin: the admin
				// surface is not theirs — sent home (the wall's idiom
				// for an unwanted page navigation).
				http.Redirect(w, r, "/", http.StatusFound)
				return
			}
			next.ServeHTTP(w, withSubject(r, subject))
			return
		}
		if apiPath(path) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"unauthenticated"}`))
			return
		}
		http.Redirect(w, r,
			"/login?target="+url.QueryEscape(r.URL.RequestURI()),
			http.StatusFound)
	})
}

// isAdminSubject reports whether the subject may reach the admin surface:
// the bootstrap subject holds the instance admin's posture (exempt by
// construction); everyone else must hold the instance-tier admin role. A
// store fault fails closed — the door does not open on an error.
func (s *Service) isAdminSubject(r *http.Request, subject string) bool {
	if subject == BootstrapSubject {
		return true
	}
	isAdmin, err := s.store.IsInstanceAdmin(r.Context(), subject)
	if err != nil {
		log.Printf("redata-server: checking the admin surface for %v: %v", subject, err)
		return false
	}
	return isAdmin
}

// isAdminPath is the admin surface's path — the wall's rejection target.
func isAdminPath(path string) bool {
	return path == "/admin" || strings.HasPrefix(path, "/admin/")
}

// requestSubject resolves the request's credentials to its subject: the
// session cookie first, then the bearer token. A missing, unknown,
// revoked, or expired credential is simply anonymous.
func (s *Service) requestSubject(r *http.Request) (string, bool) {
	if subject, ok := s.sessionSubject(r); ok {
		return subject, true
	}
	return s.bearerSubject(r)
}

// sessionSubject resolves the request's session cookie to its subject.
func (s *Service) sessionSubject(r *http.Request) (string, bool) {
	cookie, err := r.Cookie(CookieName)
	if err != nil || cookie.Value == "" {
		return "", false
	}
	subject, err := s.store.LookupAuthSession(r.Context(), HashToken(cookie.Value))
	if err != nil {
		return "", false
	}
	return subject, true
}

// bearerSubject resolves an `Authorization: Bearer <token>` header. The
// bootstrap token is compared constant-time (a static secret); stored
// tokens resolve through their sha256, so the database never sees — and
// the lookup never compares — plaintext.
func (s *Service) bearerSubject(r *http.Request) (string, bool) {
	scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	if !ok || token == "" || !strings.EqualFold(scheme, "Bearer") {
		return "", false
	}
	if s.cfg.BootstrapToken != "" &&
		subtle.ConstantTimeCompare([]byte(token), []byte(s.cfg.BootstrapToken)) == 1 {
		return BootstrapSubject, true
	}
	subject, err := s.store.LookupApiTokenByHash(r.Context(), HashToken(token))
	if err != nil {
		return "", false
	}
	return subject, true
}

// publicPath is what the wall lets through anonymously: the login page
// (its landing), the docs app, and the static assets the SPA shell loads.
func publicPath(path string) bool {
	return path == "/login" ||
		path == "/docs" || strings.HasPrefix(path, "/docs/") ||
		strings.HasPrefix(path, "/assets/") ||
		path == "/favicon.svg" || path == "/favicon.ico"
}

// apiPath is what answers 401 instead of redirecting: the GraphQL
// endpoint and the REST surface.
func apiPath(path string) bool {
	return path == "/query" || strings.HasPrefix(path, "/api/")
}

type contextKey int

const subjectKey contextKey = iota

func withSubject(r *http.Request, subject string) *http.Request {
	return r.WithContext(WithSubject(r.Context(), subject))
}

// WithSubject puts a subject on a context — the pair of SubjectFromContext
// for callers that build contexts directly (the tests drive resolvers
// without the wall's request path).
func WithSubject(ctx context.Context, subject string) context.Context {
	return context.WithValue(ctx, subjectKey, subject)
}

// Subject is the authenticated user's IdP subject, on requests that came
// through the wall with a valid session or bearer token.
func Subject(r *http.Request) (string, bool) {
	subject, ok := r.Context().Value(subjectKey).(string)
	return subject, ok
}

// SubjectFromContext is Subject's resolver-side seam: the GraphQL
// resolvers receive the context, not the request.
func SubjectFromContext(ctx context.Context) (string, bool) {
	subject, ok := ctx.Value(subjectKey).(string)
	return subject, ok
}
