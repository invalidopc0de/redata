// Package auth is reData's identity edge (auth design): the OIDC relying
// party against Keycloak and the login wall every app route and the
// GraphQL endpoint sits behind. Sessions are server-side rows keyed by a
// hashed opaque cookie value — revocable on logout, which a stateless
// signed cookie is not. The OIDC flow is the library's (coreos/go-oidc
// plus x/oauth2): the server verifies the ID token, and one canonical
// issuer serves both horizons — the browser reaches it as advertised,
// while the server's own calls are rewritten to the origin its network
// can actually connect to.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const (
	// CookieName carries the opaque session id.
	CookieName = "redata_session"

	// BootstrapSubject is the synthetic identity the REDATA_BOOTSTRAP_TOKEN
	// authenticates as: a headless caller has no IdP session to borrow a
	// subject from, and the tokens table's foreign key needs a user row —
	// NewService seeds one when a bootstrap token is configured.
	BootstrapSubject = "bootstrap"

	// sessionLifetime is how long a session row — and the cookie that
	// carries it — lives.
	sessionLifetime = 24 * time.Hour

	// stateLifetime bounds an in-flight sign-in: a state older than this
	// is expired (the browser takes seconds, not minutes).
	stateLifetime = 10 * time.Minute
)

// Config is the identity edge's configuration.
type Config struct {
	// Issuer is the canonical OIDC issuer: the origin the browser reaches
	// (discovery's document, the authorization redirect, and every token's
	// iss all carry it).
	Issuer string
	// InternalOrigin is the origin the server's own HTTP calls connect to
	// in place of the issuer's (the compose stack publishes Keycloak at
	// localhost:8082 while the server container reaches it at
	// keycloak:8082). Empty: the issuer is directly reachable from the
	// server — no rewriting.
	InternalOrigin string
	ClientID       string
	// RedirectBase is the server's public origin; the callback URL is
	// RedirectBase + /auth/callback and must match the client's
	// registered redirect URI exactly.
	RedirectBase string
	// AdminEmail names the first admin (REDATA_ADMIN_EMAIL); unset, the
	// first login becomes admin.
	AdminEmail string
	// BootstrapToken is the dev-stack's headless credential: a bearer
	// token equal to it authenticates as BootstrapSubject, for callers
	// that cannot complete a browser sign-in (the demo scripts, the python
	// client in CI). A static shared secret by design — dev-stack only;
	// empty disables the path entirely.
	BootstrapToken string
}

// AuthStore is the persistence the identity edge needs. The PostgreSQL
// implementation lives in internal/store; the interface is declared here
// (the consumer's seam) so the edge tests without a database.
type AuthStore interface {
	UpsertAuthUser(ctx context.Context, subject, email, name string) error
	CreateAuthSession(ctx context.Context, tokenHash, subject, idToken string, expiresAt time.Time) error
	LookupAuthSession(ctx context.Context, tokenHash string) (string, error)
	DeleteAuthSession(ctx context.Context, tokenHash string) (string, error)
	LookupApiTokenByHash(ctx context.Context, tokenHash string) (string, error)
	DeleteAuthSessionsBySubject(ctx context.Context, subject string) error
	CountInstanceAdmins(ctx context.Context) (int, error)
	GrantInstanceAdmin(ctx context.Context, subject string) error
	// MirrorGroups replaces the subject's mirrored Keycloak group names
	// with the names the login's claims carried (the RBAC model: group
	// membership lives in Keycloak; re:Data mirrors names only).
	MirrorGroups(ctx context.Context, subject string, names []string) error
	// IsInstanceAdmin reports whether the subject holds the instance-tier
	// admin role — the /admin surface's gate (the wall rejects the path
	// for everyone else).
	IsInstanceAdmin(ctx context.Context, subject string) (bool, error)
}

// Service is the relying party: the provider and verifier from discovery,
// the endpoint configuration both horizons share, the HTTP client that
// reaches the issuer's origin at the server-side one, and the in-flight
// sign-in states.
type Service struct {
	cfg      Config
	store    AuthStore
	provider *oidc.Provider
	verifier *oidc.IDTokenVerifier
	endpoint *oauth2.Config
	client   *http.Client
	// endSessionURL is the IdP's RP-initiated logout endpoint, from the
	// discovery document; empty when the IdP publishes none (logout then
	// stays local — the recorded fallback).
	endSessionURL string
	states        *stateStore
}

// NewService builds the service: discovery against the canonical issuer
// (Keycloak must be up — compose gates the start on its health), then the
// endpoint configuration and the client. One issuer, two reachabilities:
// the browser uses the advertised origin untouched, while the server's own
// calls (discovery, the code exchange, the JWKS fetch) ride a client that
// connects to InternalOrigin instead — Keycloak derives every token's iss
// from the browser-facing hostname, so the canonical issuer must be the
// one the tokens carry, and the rewrite keeps the server's side reachable.
// With no InternalOrigin the issuer is directly reachable and the client
// is the default's.
func NewService(ctx context.Context, cfg Config, store AuthStore) (*Service, error) {
	client := &http.Client{Transport: newIssuerTransport(cfg.Issuer, cfg.InternalOrigin)}
	provider, err := oidc.NewProvider(oidc.ClientContext(ctx, client), cfg.Issuer)
	if err != nil {
		return nil, fmt.Errorf("oidc discovery %s: %w", cfg.Issuer, err)
	}
	// The RP-initiated logout endpoint rides the discovery document — the
	// library's seam for the fields its API does not expose.
	var metadata struct {
		EndSessionEndpoint string `json:"end_session_endpoint"`
	}
	if err := provider.Claims(&metadata); err != nil {
		return nil, fmt.Errorf("oidc discovery claims: %w", err)
	}
	// A configured bootstrap token authenticates as a synthetic user; the
	// tokens table's foreign key needs the user row to exist.
	if cfg.BootstrapToken != "" {
		if err := store.UpsertAuthUser(ctx, BootstrapSubject,
			"bootstrap@redata.local", "Bootstrap (headless)"); err != nil {
			return nil, fmt.Errorf("seeding bootstrap user: %w", err)
		}
	}
	base := strings.TrimRight(cfg.RedirectBase, "/")
	return &Service{
		cfg:      cfg,
		store:    store,
		provider: provider,
		verifier: provider.Verifier(&oidc.Config{ClientID: cfg.ClientID}),
		endpoint: &oauth2.Config{
			ClientID:    cfg.ClientID,
			Endpoint:    provider.Endpoint(),
			RedirectURL: base + "/auth/callback",
			Scopes:      []string{oidc.ScopeOpenID},
		},
		client:        client,
		endSessionURL: metadata.EndSessionEndpoint,
		states:        newStateStore(),
	}, nil
}

// newIssuerTransport rewrites the issuer's origin to the internal one for
// the server's own calls — the browser-facing URL the issuer advertises is
// not the address the server container connects to. Requests that do not
// target the issuer's origin pass through untouched. With no internal
// origin (or an equal one) the default transport is returned as-is; a
// misconfigured origin then fails loudly at discovery's first request
// rather than silently here.
func newIssuerTransport(issuer, internalOrigin string) http.RoundTripper {
	if internalOrigin == "" || internalOrigin == issuer {
		return http.DefaultTransport
	}
	public, perr := url.Parse(issuer)
	internal, ierr := url.Parse(internalOrigin)
	if perr != nil || ierr != nil {
		return http.DefaultTransport
	}
	return &issuerTransport{
		public:   public,
		internal: internal,
		base:     http.DefaultTransport,
	}
}

type issuerTransport struct {
	public   *url.URL
	internal *url.URL
	base     http.RoundTripper
}

func (t *issuerTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme == t.public.Scheme && req.URL.Host == t.public.Host {
		out := req.Clone(req.Context())
		out.URL.Scheme = t.internal.Scheme
		out.URL.Host = t.internal.Host
		req = out
	}
	return t.base.RoundTrip(req)
}

// withClient rides the rewriting client on the context both libraries
// read: go-oidc's ClientContext (the JWKS fetch) and x/oauth2's HTTPClient
// (the code exchange).
func withClient(ctx context.Context, client *http.Client) context.Context {
	ctx = oidc.ClientContext(ctx, client)
	return context.WithValue(ctx, oauth2.HTTPClient, client)
}

// Login starts the sign-in: it validates the target (the page to return
// to after the round trip), records the PKCE verifier against a
// single-use state, and redirects the browser to Keycloak.
func (s *Service) Login(w http.ResponseWriter, r *http.Request) {
	target := validTarget(r.URL.Query().Get("target"))
	verifier := oauth2.GenerateVerifier()
	state := randomToken(16)
	s.states.put(state, loginState{
		verifier: verifier,
		target:   target,
		expires:  time.Now().Add(stateLifetime),
	})
	http.Redirect(w, r,
		s.endpoint.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier)),
		http.StatusFound)
}

// Callback completes the sign-in: the state (single-use, PKCE-bound), the
// code exchange, and the ID token verification are the library's; what
// follows is reData's — the user row keyed by the IdP subject, the
// first-admin seeding, and the session.
func (s *Service) Callback(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	if errMsg := query.Get("error"); errMsg != "" {
		http.Error(w, "sign-in was not completed: "+errMsg, http.StatusBadRequest)
		return
	}
	st, ok := s.states.take(query.Get("state"))
	if !ok {
		http.Error(w, "unknown or expired sign-in state", http.StatusBadRequest)
		return
	}
	token, err := s.endpoint.Exchange(withClient(r.Context(), s.client),
		query.Get("code"), oauth2.VerifierOption(st.verifier))
	if err != nil {
		log.Printf("redata-server: oidc code exchange: %v", err)
		http.Error(w, "sign-in failed at the identity provider", http.StatusBadGateway)
		return
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok {
		http.Error(w, "the identity provider returned no id token", http.StatusBadGateway)
		return
	}
	idToken, err := s.verifier.Verify(withClient(r.Context(), s.client), rawIDToken)
	if err != nil {
		log.Printf("redata-server: oidc id token verification: %v", err)
		http.Error(w, "sign-in failed verification", http.StatusBadGateway)
		return
	}
	var claims struct {
		Subject string `json:"sub"`
		Email   string `json:"email"`
		Name    string `json:"name"`
	}
	if err := idToken.Claims(&claims); err != nil || claims.Subject == "" {
		http.Error(w, "the identity provider returned no subject", http.StatusBadGateway)
		return
	}
	// The group-claim mirroring (RBAC design: "The model"): Keycloak's
	// group-membership mapper carries the user's group names under
	// "groups", and re:Data mirrors the names it sees — membership
	// itself stays in Keycloak. The claim is parsed apart from the core
	// claims so a shape it does not carry (or a mapper that misshapes
	// it) cannot break the sign-in.
	var rawClaims map[string]json.RawMessage
	if err := idToken.Claims(&rawClaims); err != nil {
		rawClaims = nil
	}
	groups := groupNamesFromClaims(rawClaims)

	ctx := r.Context()
	if err := s.store.UpsertAuthUser(ctx, claims.Subject, claims.Email, claims.Name); err != nil {
		log.Printf("redata-server: upsert auth user: %v", err)
		http.Error(w, "sign-in failed", http.StatusInternalServerError)
		return
	}
	// The mirror replaces the subject's names on every login — the claim
	// is the source of truth, so an absent or emptied claim clears them.
	// A mirroring failure degrades the group-claim posture until the next
	// login; like the admin seeding, it does not block the sign-in.
	if err := s.store.MirrorGroups(ctx, claims.Subject, groups); err != nil {
		log.Printf("redata-server: mirroring group claims: %v", err)
	}
	s.seedAdmin(ctx, claims.Subject, claims.Email)

	session := NewToken()
	if err := s.store.CreateAuthSession(ctx, HashToken(session), claims.Subject,
		rawIDToken, time.Now().Add(sessionLifetime)); err != nil {
		log.Printf("redata-server: create session: %v", err)
		http.Error(w, "sign-in failed", http.StatusInternalServerError)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     CookieName,
		Value:    session,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(sessionLifetime.Seconds()),
	})
	http.Redirect(w, r, st.target, http.StatusFound)
}

// Logout completes the sign-out on both sides (auth design: the deferred
// RP-initiated logout). Local revocation happens first and is the
// contract — the session row dies and the cookie clears whether or not
// the IdP leg succeeds. Then the browser is handed to the IdP's
// end_session endpoint with the session's stored ID token as
// id_token_hint: Keycloak verifies the hint by signature (its expiry is
// irrelevant) and skips its confirmation screen when the hint matches
// the client — without it, 26.x parks the browser on a "do you want to
// log out" page instead of completing the logout. The IdP ends the SSO
// session and returns to the registered post-logout URI; the next
// sign-in is a fresh credential entry rather than an SSO handoff. An IdP
// that publishes no end_session endpoint leaves logout local — the
// recorded fallback.
func (s *Service) Logout(w http.ResponseWriter, r *http.Request) {
	var idTokenHint string
	if cookie, err := r.Cookie(CookieName); err == nil {
		hint, err := s.store.DeleteAuthSession(r.Context(), HashToken(cookie.Value))
		if err != nil {
			// A missing session is the common case (double logout); any
			// error just leaves the hint empty — the client_id-only
			// fallback still names the client.
			log.Printf("redata-server: delete session: %v", err)
		}
		idTokenHint = hint
	}
	http.SetCookie(w, &http.Cookie{
		Name:     CookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	if s.endSessionURL == "" {
		http.Redirect(w, r, "/login", http.StatusFound)
		return
	}
	q := url.Values{}
	q.Set("client_id", s.cfg.ClientID)
	q.Set("post_logout_redirect_uri", strings.TrimRight(s.cfg.RedirectBase, "/")+"/login")
	if idTokenHint != "" {
		q.Set("id_token_hint", idTokenHint)
	}
	http.Redirect(w, r, s.endSessionURL+"?"+q.Encode(), http.StatusFound)
}

// BackChannelLogout consumes the IdP's back-channel logout token — the
// other leg of logout completion. Keycloak POSTs a logout_token whenever
// a session ends on its side, however it ends (the account console, an
// admin, a session policy), and reData revokes the sessions of the
// subject it names. go-oidc's VerifyLogout does the validation (the
// realm-key signature, issuer, audience, expiry, and the logout-token
// claim checks); only the IdP holds the signing key, so only it can
// produce a token that gets this far.
//
// Revocation is per subject, not per IdP session id: the session rows
// carry no sid, and revocation is idempotent — a replayed logout token
// changes nothing further, so the jti is not cached.
func (s *Service) BackChannelLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	raw := r.PostFormValue("logout_token")
	if raw == "" {
		http.Error(w, "missing logout_token", http.StatusBadRequest)
		return
	}
	logoutToken, err := s.verifier.VerifyLogout(withClient(r.Context(), s.client), raw)
	if err != nil {
		log.Printf("redata-server: back-channel logout token rejected: %v", err)
		http.Error(w, "invalid logout token", http.StatusBadRequest)
		return
	}
	if logoutToken.Subject == "" {
		// The token names only an IdP session id; reData's sessions are
		// keyed by subject, so there is nothing to map it to.
		log.Printf("redata-server: back-channel logout token carries no subject")
		http.Error(w, "logout token carries no subject", http.StatusBadRequest)
		return
	}
	if err := s.store.DeleteAuthSessionsBySubject(r.Context(), logoutToken.Subject); err != nil {
		log.Printf("redata-server: back-channel session revoke: %v", err)
		http.Error(w, "logout handling failed", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
}

// groupNamesFromClaims pulls the "groups" claim out of a verified ID
// token's raw claims. Keycloak's group-membership mapper emits a JSON
// array of group names; a single string is accepted too (a hand-rolled
// mapper's shape), and anything else — absent, malformed, a nested
// object — reads as no groups. Pure, so the parsing pins need no token.
func groupNamesFromClaims(raw map[string]json.RawMessage) []string {
	if raw == nil {
		return nil
	}
	value, ok := raw["groups"]
	if !ok {
		return nil
	}
	var names []string
	if err := json.Unmarshal(value, &names); err == nil {
		return names
	}
	var one string
	if err := json.Unmarshal(value, &one); err == nil && one != "" {
		return []string{one}
	}
	return nil
}

// seedAdmin applies the first-admin rule (auth design): REDATA_ADMIN_EMAIL
// names the first admin; unset, the first login becomes admin. The grant
// itself is guarded in SQL — only while no instance admin exists.
func (s *Service) seedAdmin(ctx context.Context, subject, email string) {
	if s.cfg.AdminEmail != "" && !strings.EqualFold(email, s.cfg.AdminEmail) {
		return
	}
	n, err := s.store.CountInstanceAdmins(ctx)
	if err != nil {
		log.Printf("redata-server: counting instance admins: %v", err)
		return
	}
	if n > 0 {
		return
	}
	if err := s.store.GrantInstanceAdmin(ctx, subject); err != nil {
		log.Printf("redata-server: seeding instance admin: %v", err)
	}
}

// loginState is one in-flight sign-in: the PKCE verifier and the target
// bound to the single-use state the browser carries through Keycloak.
type loginState struct {
	verifier string
	target   string
	expires  time.Time
}

// stateStore keeps the in-flight sign-ins. The server is single-instance
// (compose), so the states ride memory; a restart drops in-flight
// sign-ins and the browser simply starts over.
type stateStore struct {
	mu     sync.Mutex
	states map[string]loginState
}

func newStateStore() *stateStore {
	return &stateStore{states: map[string]loginState{}}
}

func (s *stateStore) put(state string, st loginState) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for key, existing := range s.states {
		if now.After(existing.expires) {
			delete(s.states, key)
		}
	}
	s.states[state] = st
}

// take consumes a state — single-use: a replayed callback finds nothing —
// and reports whether it was valid and unexpired.
func (s *stateStore) take(state string) (loginState, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, ok := s.states[state]
	delete(s.states, state)
	if !ok || time.Now().After(st.expires) {
		return loginState{}, false
	}
	return st, true
}

// validTarget is the post-sign-in redirect: a same-origin absolute path
// only. "//host" is a protocol-relative URL and "/\host" a browser-quirk
// escape — both are open redirects; anything off lands on "/".
func validTarget(target string) string {
	if !strings.HasPrefix(target, "/") ||
		strings.HasPrefix(target, "//") ||
		strings.HasPrefix(target, "/\\") ||
		strings.ContainsAny(target, "\r\n\\") {
		return "/"
	}
	return target
}

// HashToken is the at-rest form of an opaque token — session ids and API
// tokens share the sha256 idiom: a stolen database dump yields nothing
// usable.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// NewToken is a high-entropy API token: 32 random bytes, base64url. The
// plaintext is shown once at issue; only its hash is stored.
func NewToken() string {
	return randomToken(32)
}

// randomToken is a high-entropy URL-safe token (the sign-in state).
func randomToken(nBytes int) string {
	buf := make([]byte, nBytes)
	// crypto/rand.Read cannot fail on this toolchain (it panics
	// internally on failure); the error return is intentionally dropped.
	rand.Read(buf)
	return base64.RawURLEncoding.EncodeToString(buf)
}
