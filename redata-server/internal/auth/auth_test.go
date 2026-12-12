package auth

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// The identity edge's testable core: the target guard (an open redirect
// is the wall's easiest defeat), the token hashing (the at-rest idiom),
// the single-use sign-in states, the wall's routing decisions, and the
// first-admin rule. The OIDC flow itself is the library's and is exercised
// end-to-end by the browser e2e's login journey.

type fakeStore struct {
	sessions       map[string]string // token hash -> subject
	idTokens       map[string]string // token hash -> the session's stored ID token
	tokens         map[string]string // API token hash -> subject
	revokedBy      map[string]bool   // subjects whose sessions a back-channel logout cleared
	admins         int
	grantCalls     int
	mirrored       map[string][]string // subject -> the group names the last login mirrored
	instanceAdmins map[string]bool     // subjects holding the instance-tier admin role
}

func newFakeStore() *fakeStore {
	return &fakeStore{
		sessions:       map[string]string{},
		idTokens:       map[string]string{},
		tokens:         map[string]string{},
		revokedBy:      map[string]bool{},
		mirrored:       map[string][]string{},
		instanceAdmins: map[string]bool{},
	}
}

func (f *fakeStore) UpsertAuthUser(_ context.Context, _, _, _ string) error {
	return nil
}

func (f *fakeStore) CreateAuthSession(_ context.Context, tokenHash, subject, idToken string, _ time.Time) error {
	f.sessions[tokenHash] = subject
	f.idTokens[tokenHash] = idToken
	return nil
}

func (f *fakeStore) LookupAuthSession(_ context.Context, tokenHash string) (string, error) {
	subject, ok := f.sessions[tokenHash]
	if !ok {
		return "", errors.New("not found")
	}
	return subject, nil
}

func (f *fakeStore) LookupApiTokenByHash(_ context.Context, tokenHash string) (string, error) {
	subject, ok := f.tokens[tokenHash]
	if !ok {
		return "", errors.New("not found")
	}
	return subject, nil
}

func (f *fakeStore) DeleteAuthSessionsBySubject(_ context.Context, subject string) error {
	for hash, s := range f.sessions {
		if s == subject {
			delete(f.sessions, hash)
		}
	}
	f.revokedBy[subject] = true
	return nil
}

func (f *fakeStore) DeleteAuthSession(_ context.Context, tokenHash string) (string, error) {
	delete(f.sessions, tokenHash)
	hint := f.idTokens[tokenHash]
	delete(f.idTokens, tokenHash)
	return hint, nil
}

func (f *fakeStore) CountInstanceAdmins(_ context.Context) (int, error) {
	return f.admins, nil
}

func (f *fakeStore) GrantInstanceAdmin(_ context.Context, _ string) error {
	f.grantCalls++
	return nil
}

func (f *fakeStore) MirrorGroups(_ context.Context, subject string, names []string) error {
	f.mirrored[subject] = names
	return nil
}

func (f *fakeStore) IsInstanceAdmin(_ context.Context, subject string) (bool, error) {
	return f.instanceAdmins[subject], nil
}

func TestGroupNamesFromClaims(t *testing.T) {
	// The group-claim parsing (RBAC design: "The model"): Keycloak's
	// mapper emits an array; a single string is tolerated; anything else
	// reads as no groups — a misshapen claim must never break a login.
	cases := []struct {
		name string
		raw  map[string]json.RawMessage
		want []string
	}{
		{"nil claims", nil, nil},
		{"absent claim", map[string]json.RawMessage{"sub": json.RawMessage(`"abc"`)}, nil},
		{"array", map[string]json.RawMessage{"groups": json.RawMessage(`["test-teams", "range-safety"]`)},
			[]string{"test-teams", "range-safety"}},
		{"empty array", map[string]json.RawMessage{"groups": json.RawMessage(`[]`)}, []string{}},
		{"single string", map[string]json.RawMessage{"groups": json.RawMessage(`"test-teams"`)},
			[]string{"test-teams"}},
		{"malformed", map[string]json.RawMessage{"groups": json.RawMessage(`{"nested": true}`)}, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := groupNamesFromClaims(c.raw)
			if len(got) != len(c.want) {
				t.Fatalf("groupNamesFromClaims = %v, want %v", got, c.want)
			}
			for i := range got {
				if got[i] != c.want[i] {
					t.Fatalf("groupNamesFromClaims = %v, want %v", got, c.want)
				}
			}
		})
	}
}

func TestValidTarget(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"/explore", "/explore"},
		{"/explore?q=x", "/explore?q=x"},
		{"", "/"},
		{"explore", "/"},
		{"http://evil.example", "/"},
		{"//evil.example", "/"},
		{"/\\evil.example", "/"},
		{"/explore\r\nSet-Cookie: x", "/"},
		{"/explore\\x", "/"},
	}
	for _, c := range cases {
		if got := validTarget(c.in); got != c.want {
			t.Errorf("validTarget(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestHashToken(t *testing.T) {
	got := HashToken("session-value")
	if len(got) != 64 {
		t.Fatalf("hash length %d, want 64 hex chars", len(got))
	}
	if _, err := hex.DecodeString(got); err != nil {
		t.Fatalf("hash is not hex: %v", err)
	}
	if HashToken("session-value") != got {
		t.Fatal("hash is not deterministic")
	}
	if HashToken("other") == got {
		t.Fatal("distinct tokens hash alike")
	}
}

func TestNewToken(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 100; i++ {
		tok := NewToken()
		if seen[tok] {
			t.Fatal("NewToken repeated a value")
		}
		seen[tok] = true
		if strings.ContainsAny(tok, "+/=") {
			t.Fatalf("token %q is not URL-safe", tok)
		}
	}
}

func TestStateStore(t *testing.T) {
	states := newStateStore()
	states.put("state-1", loginState{
		verifier: "v1",
		target:   "/explore",
		expires:  time.Now().Add(stateLifetime),
	})
	states.put("state-2", loginState{
		verifier: "v2",
		target:   "/",
		expires:  time.Now().Add(-time.Second), // already expired
	})

	got, ok := states.take("state-1")
	if !ok || got.verifier != "v1" || got.target != "/explore" {
		t.Fatalf("take(state-1) = %+v, %v", got, ok)
	}
	// Single use: a replayed callback finds nothing.
	if _, ok := states.take("state-1"); ok {
		t.Fatal("a consumed state was reusable")
	}
	// Unknown and expired states both fail closed.
	if _, ok := states.take("state-3"); ok {
		t.Fatal("unknown state was accepted")
	}
	if _, ok := states.take("state-2"); ok {
		t.Fatal("expired state was accepted")
	}
}

func TestWallDecisions(t *testing.T) {
	store := newFakeStore()
	const token = "session-token"
	store.sessions[HashToken(token)] = "subject-1"

	svc := &Service{store: store}
	stub := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subject, ok := Subject(r); ok {
			w.Header().Set("X-Subject", subject)
		}
		w.WriteHeader(http.StatusOK)
	})
	wall := svc.Wall(stub)

	do := func(method, path, cookie string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: CookieName, Value: cookie})
		}
		rec := httptest.NewRecorder()
		wall.ServeHTTP(rec, req)
		return rec
	}

	// Anonymous API calls get 401 — never a redirect.
	for _, path := range []string{"/query", "/api/v1/runs/x/timeseries"} {
		rec := do(http.MethodPost, path, "")
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("anonymous POST %s = %d, want 401", path, rec.Code)
		}
	}

	// Anonymous page navigations redirect to the login handoff,
	// remembering the target.
	rec := do(http.MethodGet, "/explore", "")
	if rec.Code != http.StatusFound ||
		rec.Header().Get("Location") != "/login?target=%2Fexplore" {
		t.Errorf("anonymous GET /explore = %d %q", rec.Code, rec.Header().Get("Location"))
	}
	rec = do(http.MethodGet, "/explore?q=x", "")
	if rec.Header().Get("Location") != "/login?target=%2Fexplore%3Fq%3Dx" {
		t.Errorf("query-riding target = %q", rec.Header().Get("Location"))
	}

	// The public exceptions pass anonymously: the login landing, the docs
	// app, and the static assets.
	for _, path := range []string{"/login", "/docs/", "/docs/guide/", "/assets/index.js", "/favicon.svg"} {
		if rec := do(http.MethodGet, path, ""); rec.Code != http.StatusOK {
			t.Errorf("anonymous GET %s = %d, want the public pass-through", path, rec.Code)
		}
	}

	// A valid session passes through, with the subject on the context.
	rec = do(http.MethodGet, "/explore", token)
	if rec.Code != http.StatusOK || rec.Header().Get("X-Subject") != "subject-1" {
		t.Errorf("authenticated GET /explore = %d subject %q", rec.Code, rec.Header().Get("X-Subject"))
	}
	if rec := do(http.MethodPost, "/query", token); rec.Code != http.StatusOK {
		t.Errorf("authenticated POST /query = %d", rec.Code)
	}

	// An unknown cookie value is anonymous.
	if rec := do(http.MethodGet, "/explore", "forged"); rec.Code != http.StatusFound {
		t.Errorf("forged cookie = %d, want the wall", rec.Code)
	}
}

func TestWallRejectsTheAdminSurface(t *testing.T) {
	// The admin surface sits behind the wall AND its instance-admin gate:
	// authenticated non-admins are sent home, admins pass, the bootstrap
	// subject holds the posture, and anonymous navigations get the login
	// handoff like every other app route.
	store := newFakeStore()
	const plainToken = "plain-session"
	const adminToken = "admin-session"
	store.sessions[HashToken(plainToken)] = "subject-1"
	store.sessions[HashToken(adminToken)] = "subject-admin"
	store.instanceAdmins["subject-admin"] = true

	svc := &Service{cfg: Config{BootstrapToken: "bootstrap-secret"}, store: store}
	stub := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	wall := svc.Wall(stub)

	do := func(path string, cookie, bearer string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: CookieName, Value: cookie})
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		rec := httptest.NewRecorder()
		wall.ServeHTTP(rec, req)
		return rec
	}

	// Anonymous: the login handoff, remembering the target.
	rec := do("/admin", "", "")
	if rec.Code != http.StatusFound ||
		rec.Header().Get("Location") != "/login?target=%2Fadmin" {
		t.Errorf("anonymous GET /admin = %d %q", rec.Code, rec.Header().Get("Location"))
	}

	// Authenticated but not an instance admin: sent home.
	rec = do("/admin", plainToken, "")
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/" {
		t.Errorf("non-admin GET /admin = %d %q", rec.Code, rec.Header().Get("Location"))
	}

	// The instance admin passes; so does the bootstrap subject (the
	// instance admin's posture, exempt by construction).
	if rec := do("/admin", adminToken, ""); rec.Code != http.StatusOK {
		t.Errorf("admin GET /admin = %d, want the pass-through", rec.Code)
	}
	if rec := do("/admin", "", "bootstrap-secret"); rec.Code != http.StatusOK {
		t.Errorf("bootstrap GET /admin = %d, want the pass-through", rec.Code)
	}

	// The gate is the admin surface's alone — every other route passes
	// the plain session untouched.
	if rec := do("/explore", plainToken, ""); rec.Code != http.StatusOK {
		t.Errorf("non-admin GET /explore = %d, want the pass-through", rec.Code)
	}
}

func TestWallBearer(t *testing.T) {
	store := newFakeStore()
	const apiToken = "api-token-value"
	store.tokens[HashToken(apiToken)] = "subject-token"

	svc := &Service{cfg: Config{BootstrapToken: "bootstrap-secret"}, store: store}
	stub := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subject, ok := Subject(r); ok {
			w.Header().Set("X-Subject", subject)
		}
		w.WriteHeader(http.StatusOK)
	})
	wall := svc.Wall(stub)

	do := func(bearer string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/query", nil)
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		rec := httptest.NewRecorder()
		wall.ServeHTTP(rec, req)
		return rec
	}

	// A stored token authenticates as its subject.
	rec := do(apiToken)
	if rec.Code != http.StatusOK || rec.Header().Get("X-Subject") != "subject-token" {
		t.Errorf("valid bearer = %d subject %q", rec.Code, rec.Header().Get("X-Subject"))
	}

	// The bootstrap token authenticates as the bootstrap subject.
	rec = do("bootstrap-secret")
	if rec.Code != http.StatusOK || rec.Header().Get("X-Subject") != BootstrapSubject {
		t.Errorf("bootstrap bearer = %d subject %q", rec.Code, rec.Header().Get("X-Subject"))
	}

	// An unknown token, a wrong bootstrap value, and malformed headers are
	// all anonymous — the API answers 401, never a redirect.
	for _, bearer := range []string{"unknown-token", "Bootstrap-secret", "not-the-bootstrap"} {
		if rec := do(bearer); rec.Code != http.StatusUnauthorized {
			t.Errorf("bearer %q = %d, want 401", bearer, rec.Code)
		}
	}
	req := httptest.NewRequest(http.MethodPost, "/query", nil)
	req.Header.Set("Authorization", "Token "+apiToken)
	rec = httptest.NewRecorder()
	wall.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("wrong scheme = %d, want 401", rec.Code)
	}
	req = httptest.NewRequest(http.MethodPost, "/query", nil)
	req.Header.Set("Authorization", "Bearer")
	rec = httptest.NewRecorder()
	wall.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("empty bearer = %d, want 401", rec.Code)
	}

	// A revoked token (gone from the store) is anonymous again.
	delete(store.tokens, HashToken(apiToken))
	if rec := do(apiToken); rec.Code != http.StatusUnauthorized {
		t.Errorf("revoked bearer = %d, want 401", rec.Code)
	}
}

func TestBackChannelLogout(t *testing.T) {
	// The handler's plumbing: a missing token is a 400 and a non-POST is
	// a 405. The verification paths need a real provider's verifier (a
	// hand-built Service has none) — the live stack exercises them: the
	// e2e logout flow drives end_session, which Keycloak answers with a
	// back-channel token, and a garbage token against the endpoint gets
	// the verification rejection.
	store := newFakeStore()
	svc := &Service{store: store}

	rec := httptest.NewRecorder()
	svc.BackChannelLogout(rec, httptest.NewRequest(http.MethodPost, "/auth/backchannel/logout", nil))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("missing logout_token = %d, want 400", rec.Code)
	}

	rec = httptest.NewRecorder()
	svc.BackChannelLogout(rec, httptest.NewRequest(http.MethodGet, "/auth/backchannel/logout", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET = %d, want 405", rec.Code)
	}
}

func TestLogoutRedirects(t *testing.T) {
	// Local revocation is the contract; the IdP leg is a redirect to the
	// discovery document's end_session endpoint when one exists, and the
	// plain login landing when it does not. The session's stored ID token
	// rides as id_token_hint — Keycloak skips its confirmation screen
	// only for a hint that matches the client.
	store := newFakeStore()
	const token = "session-token"
	if err := store.CreateAuthSession(context.Background(), HashToken(token),
		"subject-1", "the-id-token", time.Now().Add(time.Hour)); err != nil {
		t.Fatalf("CreateAuthSession: %v", err)
	}

	do := func(endSessionURL string) *httptest.ResponseRecorder {
		svc := &Service{
			cfg:           Config{ClientID: "redata-browser", RedirectBase: "http://localhost:8080"},
			store:         store,
			endSessionURL: endSessionURL,
		}
		req := httptest.NewRequest(http.MethodGet, "/auth/logout", nil)
		req.AddCookie(&http.Cookie{Name: CookieName, Value: token})
		rec := httptest.NewRecorder()
		svc.Logout(rec, req)
		return rec
	}

	rec := do("http://localhost:8180/realms/marktronics/protocol/openid-connect/logout")
	loc := rec.Header().Get("Location")
	if rec.Code != http.StatusFound ||
		!strings.HasPrefix(loc, "http://localhost:8180/realms/marktronics/protocol/openid-connect/logout?") ||
		!strings.Contains(loc, "client_id=redata-browser") ||
		!strings.Contains(loc, "post_logout_redirect_uri=http") ||
		!strings.Contains(loc, "id_token_hint=the-id-token") {
		t.Errorf("logout with end_session = %d %q", rec.Code, loc)
	}
	// The session died locally even though the IdP leg is a redirect.
	if _, ok := store.sessions[HashToken(token)]; ok {
		t.Fatal("logout left the session row alive")
	}

	// A session without a stored hint (created before the hint column)
	// redirects without the parameter — the client_id-only fallback.
	const bareToken = "bare-session-token"
	store.sessions[HashToken(bareToken)] = "subject-2"
	svc := &Service{
		cfg:           Config{ClientID: "redata-browser", RedirectBase: "http://localhost:8080"},
		store:         store,
		endSessionURL: "http://localhost:8180/realms/marktronics/protocol/openid-connect/logout",
	}
	req := httptest.NewRequest(http.MethodGet, "/auth/logout", nil)
	req.AddCookie(&http.Cookie{Name: CookieName, Value: bareToken})
	rec = httptest.NewRecorder()
	svc.Logout(rec, req)
	if strings.Contains(rec.Header().Get("Location"), "id_token_hint") {
		t.Errorf("hintless session carried id_token_hint: %q", rec.Header().Get("Location"))
	}

	rec = do("")
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/login" {
		t.Errorf("logout without end_session = %d %q", rec.Code, rec.Header().Get("Location"))
	}
}

func TestSeedAdmin(t *testing.T) {
	run := func(adminEmail, email string, admins int) int {
		store := newFakeStore()
		store.admins = admins
		svc := &Service{cfg: Config{AdminEmail: adminEmail}, store: store}
		svc.seedAdmin(context.Background(), "subject-1", email)
		return store.grantCalls
	}
	// Unset admin email: the first login becomes admin; a later one does
	// not (an admin already exists).
	if got := run("", "anyone@example.com", 0); got != 1 {
		t.Errorf("unset admin email, no admins: grants = %d, want 1", got)
	}
	if got := run("", "anyone@example.com", 1); got != 0 {
		t.Errorf("unset admin email, admin exists: grants = %d, want 0", got)
	}
	// Set admin email: only the named user seeds, and only while the slot
	// is empty.
	if got := run("admin@example.com", "other@example.com", 0); got != 0 {
		t.Errorf("non-matching email: grants = %d, want 0", got)
	}
	if got := run("admin@example.com", "Admin@Example.com", 0); got != 1 {
		t.Errorf("matching email (case-insensitive): grants = %d, want 1", got)
	}
	if got := run("admin@example.com", "admin@example.com", 1); got != 0 {
		t.Errorf("matching email, admin exists: grants = %d, want 0", got)
	}
}
