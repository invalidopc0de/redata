package auth

import (
	"context"
	"encoding/hex"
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
	sessions   map[string]string // token hash -> subject
	admins     int
	grantCalls int
}

func newFakeStore() *fakeStore {
	return &fakeStore{sessions: map[string]string{}}
}

func (f *fakeStore) UpsertAuthUser(_ context.Context, _, _, _ string) error {
	return nil
}

func (f *fakeStore) CreateAuthSession(_ context.Context, tokenHash, subject string, _ time.Time) error {
	f.sessions[tokenHash] = subject
	return nil
}

func (f *fakeStore) LookupAuthSession(_ context.Context, tokenHash string) (string, error) {
	subject, ok := f.sessions[tokenHash]
	if !ok {
		return "", errors.New("not found")
	}
	return subject, nil
}

func (f *fakeStore) DeleteAuthSession(_ context.Context, tokenHash string) error {
	delete(f.sessions, tokenHash)
	return nil
}

func (f *fakeStore) CountInstanceAdmins(_ context.Context) (int, error) {
	return f.admins, nil
}

func (f *fakeStore) GrantInstanceAdmin(_ context.Context, _ string) error {
	f.grantCalls++
	return nil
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
	got := hashToken("session-value")
	if len(got) != 64 {
		t.Fatalf("hash length %d, want 64 hex chars", len(got))
	}
	if _, err := hex.DecodeString(got); err != nil {
		t.Fatalf("hash is not hex: %v", err)
	}
	if hashToken("session-value") != got {
		t.Fatal("hash is not deterministic")
	}
	if hashToken("other") == got {
		t.Fatal("distinct tokens hash alike")
	}
}

func TestRandomToken(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 100; i++ {
		tok := randomToken(32)
		if seen[tok] {
			t.Fatal("randomToken repeated a value")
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
	store.sessions[hashToken(token)] = "subject-1"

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
