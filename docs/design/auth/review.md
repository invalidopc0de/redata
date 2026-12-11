# Auth — review register

## Commit 1 (2026-12-11): the wall, `c04b443`

One commit carrying the wall AND the e2e fixture, per the PDR's
sequencing condition — the suite was never red between commits.

- **Gates:** go build/vet/test (9 packages; 5 new auth integration
  tests against a throwaway postgres, dev DB untouched, demo run
  pf07-flight-v5 intact); tsc; unit 483/483; lint at the 2-warning
  baseline; full e2e **73/73, 0 skipped** (69 baseline + 3 auth pins +
  1 setup login).
- **Live verification:** compose up with Keycloak healthy, migration
  00013 applied; anon `/explore` → 302 `/login?target=%2Fexplore`;
  anon `/query` → 401; `/docs/` and `/login` public; `/auth/login` →
  302 to Keycloak with an S256 challenge; scripted browser: anon hits
  the wall, pilot's round trip lands `/explore` with Sign out, logout
  returns to the wall; DB shows the user row and the instance-admin
  seed.
- **Keycloak 26.8.2** (`quay.io/keycloak/keycloak:26.8.2`) on port
  **8082** (8081 belonged to another local stack); realm imported from
  the versioned file; seeded users pilot and copilot.
- **OIDC:** coreos/go-oidc v3.22.0 + golang.org/x/oauth2 v0.36.0,
  vendored; `VerifierOption`/`ClientContext` confirmed in source before
  use.
- **Logout:** local revocation only (session row delete + cookie clear
  + `/login`); RP-initiated deferred to commit 2, where go-oidc's
  back-channel `VerifyLogout` lands.
- **StorageState boundary:** `AUTH_STATE` exported from helpers.ts;
  config-level `storageState` flows into both `browser.newContext()`
  and the built-in `request` fixture (proven empirically — the bundled
  fixture code misleads); the only manual retrows were the 10 explicit
  `playwright.request.newContext` sites across 5 specs. Anonymous and
  logout tests use explicit empty states. No tokens pre-built (commit
  2's scope).

### What resisted (recorded for the later commits)

1. **Split-horizon failed live.** Keycloak derives the token `iss` from
   the browser's Host header, not from the server's exchange endpoint —
   "issued by a different provider". Replaced with one canonical
   issuer (`KC_HOSTNAME=localhost`, `KC_HTTP_PORT=8082`) plus a
   server-side origin-rewrite transport injected through
   `oidc.ClientContext` and the `oauth2.HTTPClient` ctx keys;
   `REDATA_AUTH_PUBLIC_ISSUER` became `REDATA_AUTH_INTERNAL_ORIGIN`.
   Simpler and library-driven.
2. **PKCE option:** `S256ChallengeOption` on Exchange sends the
   challenge to the token endpoint (`code_verifier_missing`); the
   correct option is `VerifierOption`.
3. The Keycloak image ships no curl — the healthcheck uses bash
   `/dev/tcp` (verified in-image).
4. Frontend 401 handling is a **fetch wrapper** (urql `fetch` client
   option at the transport layer) rather than a custom exchange — same
   contract, no new wonka dependency.

### Assumptions recorded

- The commit message was amended pre-push to describe the final design.
- `.env.example` documents `KEYCLOAK_HTTP_PORT=8082`.
- Realm redirect URIs assume the default 8080/8082 ports.
- The python client and the demo scripts 401 against the wall until
  commit 2 — expected, recorded, not fixed here.

Orchestrator independent re-runs at record time: fast gates 483/483,
tsc, lint at baseline, go build/vet clean; full e2e independently re-run
at record time: 73/73 passed.
