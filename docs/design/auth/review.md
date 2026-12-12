# Auth — review register

> The entries record the slices as reviewed. The IdP facts they cite —
> redata's own Keycloak service on port 8082, the realm file under
> `deploy/keycloak/` — predate the family IAM migration: one Keycloak
> serving the `marktronics` realm, run from the design kit's `iam/` stack.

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

## Commit 2 (2026-12-11): API tokens, client bearer, logout completion — `03fca26`

- **Gates:** go build/vet/test (token tests + migration 00014 against a
  throwaway postgres); client pytest **90/90** (82 + 8); tsc; unit
  485/485 (+2 AccountMenu); lint at baseline; full e2e **77/77, 0
  skipped** (73 + 4 token pins).
- **Live:** bootstrap → issue → bearer query → list-without-plaintext →
  revoke → 401 via curl; RP-initiated logout completes to `/login` with
  the credential form reappearing (the IdP session is genuinely dead);
  back-channel proven the other way — a second context's logout killed
  the first context's reData session (per-subject revocation); the demo
  script with the bootstrap token loads pf07-flight-v6 (3,672,600 rows,
  52 channels, typed checks PASS); smoke.py green through the wall.
- **Bootstrap (delegated decision, recorded):** `REDATA_BOOTSTRAP_TOKEN`
  honored in the bearer path, constant-time compare, empty disables it;
  authenticates as a seeded `bootstrap` user row. Taken over the
  alternatives because every headless option is a static shared secret
  in some form — a confidential client's secret would be a worse one.
  Dev-stack only; `.env.example` documents it, the local `.env` carries
  one and is git-ignored.
- **Logout completion, both legs:** RP-initiated `end_session` with
  `id_token_hint` plus the back-channel `VerifyLogout` endpoint (the
  realm registers it). The hint is load-bearing: Keycloak 26 parks the
  browser on a "Do you want to log out?" screen without it, and verifies
  the hint by SIGNATURE only (expiry irrelevant, confirmed in
  LogoutEndpoint source) — so the ID token is stored on the session row
  (migration 00014). It is not an auth credential; the wall never
  accepts it. Revocation is per subject and idempotent; no jti cache.
- **Client 0.3.0:** `Client(token=...)` / `$REDATA_TOKEN`; 401 raises
  `AuthenticationError` naming the cause; the upload path too.
- **Operational notes for the register:** realm import needs container
  RECREATION — `restart` keeps the writable layer and silently skips
  ("Realm 'redata' already exists"), keeping a stale client;
  `--force-recreate` fixed it. The admin-API session-logout endpoints
  are 404 in 26.8. Explore.test's urql mock crashed 72 tests once the
  AccountMenu read mutation state (mock shapes updated). Codegen type
  names carry the `Mutation` infix.
- **Deliberate non-change (follow-up candidate):** the design's fixture
  sentence "API-level setups take a server-issued token" was not
  implemented — pin 3 (a bearer walks a cookie-less context through
  wall AND page) proves the headless path instead. Recorded as a
  possible follow-up, not a defect.
- **Frontend/bearer interaction:** none — the fetch wrapper reacts only
  to 401s, and bearer-authenticated queries never produce one.

Orchestrator independent re-runs at record time: fast gates 485/485,
tsc, lint at baseline, client pytest 90/90, go build/vet clean; full
e2e independently re-run at record time: 77/77 passed.

## Commit 3 (2026-12-11): RBAC enforcement + Roles panel — `e49a45f`

- **Gates:** go build/vet/test (role/authorship integration tests +
  migration 00015 against a throwaway postgres); tsc; unit 488/488
  (+3 RolesPanel); lint at baseline; client pytest not run — client
  code did not move; full e2e **81/81, 0 skipped** (77 + 4 RBAC pins).
- **Resolution:** `store.resolveScope` is a pure function — system row
  wins, else nearest ancestor group's row, else the instance row, else
  none — unit-pinned for all four outcomes and integration-pinned
  against a real two-level tree. No caching: it runs per write; the
  table is small and writes rare, so correctness beats a staleness-prone
  cache.
- **Placement:** resolvers. The wall answers authentication (401);
  authorization depends on the write's target (the run's system, the
  tag's author), which only the resolver knows after loading it. The
  one REST write endpoint (timeseries upload) carries the same check and
  answers a literal HTTP 403; GraphQL rejections ride the response as
  errors whose message IS the reason, consumed verbatim by the existing
  UI idiom and the python client's error path.
- **Matrix interpretations (delegated, recorded in the commit body):**
  snapshot capture and system creation — writes the matrix never lists —
  fall to the admin tier (conservative reading); cross-run snapshots
  require admin on every captured run's system. Tag update/delete is
  author-or-admin with the author role-independent; pre-RBAC tags
  (NULL author, migration 00015) are admin-only. Role management
  (roles/users queries, setRole, panel visibility) is
  instance-admin-only; scoped role management is a deferred refinement.
  The bootstrap subject is exempt from every check (a role row for it
  would collide with first-admin seeding).
- **Additions beyond the named GraphQL surface:** `me { subject
  isAdmin }` (the fixture reads the actor's own subject because email
  matching breaks when realm recreations churn subjects), a `users`
  query with User/RoleState/Role/RoleScope types, and GetProperty /
  GetAnnotation / GetSystem store reads for scoping.
- **What resisted:** duplicate auth subjects from Keycloak recreations
  — the dev DB held two pilots and two copilots and the instance-admin
  row sat on a STALE pilot, which would have made every write journey
  fail as viewer-equivalent; fixed by wiping non-bootstrap users
  (re-provisioned at login). It recurred mid-session (Keycloak
  externally recreated at 10:44 UTC), which validated the `me.subject`
  fixture design. Existing Go tests hit the new pre-checks and were
  updated with rationale; gqlgen emitted duplicate panic stubs for the
  new fields; the Playwright fixture's `use` param tripped
  rules-of-hooks; jsdom needed hasPointerCapture polyfills for radix
  Select.
- **Pinned, not e2e'd:** group-tier inheritance and override have no
  e2e rows because the tree ships empty and v1 has no group mutation
  (run-browser D5) — they are unit-pinned; e2e proves system-scope
  rows, viewer-equivalent denial, author-or-admin, and the panel.
- **Environment findings (not the slice's doing):** a stray
  `redata-test-pg` container (port 55432, up 4 days) is running and is
  NOT the child's; Keycloak was externally recreated mid-session; each
  KC recreation orphans user rows, so the users table grows until
  cleaned.

Orchestrator independent re-runs at record time: fast gates 488/488,
tsc, lint at baseline, go build/vet clean; full e2e independently re-run
at record time: 81/81 passed.

## Commit 4 (2026-12-11): per-user state — `07b615e` (slice complete)

- **Gates:** go build/vet/test (TestAuthStateRoundTrip integration);
  tsc; unit **484/484** (488 minus the six localStorage I/O pins — 2 in
  favoriteSystems, 4 in savedViews — deleted with the I/O, plus 2
  DiscoveryPane pins on the in-memory fake server); lint at baseline;
  client code untouched; full e2e **84/84, 0 skipped**, re-run clean
  post-commit.
- **Mutation shape:** whole-bundle — `state: UserState!` query plus
  `putState(input: StateInput!)` that REPLACES the bundle. The server
  stays trivial (stores and returns; no merge semantics) and the client
  owns the merge: `useUserState` treats the server row as truth over an
  optimistic pending layer and serializes writes through a queue so a
  change landing mid-flight cannot lose an update to the whole-bundle
  write. No RBAC gate — personal data, the subject is the only key. A
  missing row reads as the empty bundle.
- **localStorage removal:** favoriteSystems loses its storage key and
  loader (toggle is now pure); savedViews loses both keys, its loaders,
  the store writer, and `isSavedView` (the server types the bundle now);
  DiscoveryPane's three storage-seeded state slices become useUserState
  with a mutation-error Alert and an sr-only status region (the pane had
  none). `usePersistedWidth` (splitter width) STAYS on localStorage —
  device state, outside the design's bundle.
- **Star keyboard:** left as-is — the run-browser register already logs
  it as the channel tree's remove-button trade-off, and async mutations
  do not make the focus fix free.
- **What resisted:** the preset-hide journey had relied on localStorage
  dying with its context; server-side hiding leaked across journeys and
  was fixed by snapshot/restore of the pilot bundle around every
  state-writing journey. Reload-persistence journeys raced the
  optimistic write → `stateWriteLanded` (waitForResponse on the putState
  POST) before each reload. The unit harness's localStorage mocks became
  an in-memory fake server (putState mutates; a fresh mount re-reads —
  the persistence path). Copilot's bundle leaked across runs →
  snapshot/restore plus a deterministic reset-to-empty.
- **Correction to the register's environment note:** `redata-test-pg`
  on :55432 is the repo's DOCUMENTED test postgres (the store-test
  header names it), not a stray — the integration suites ran against it
  and it stays.

Orchestrator independent re-runs at record time: fast gates 484/484,
tsc, lint at baseline, go build/vet clean; full e2e independently re-run
at record time: 84/84 passed.

## Post-packet UI round (2026-12-11 night): `d2d8a47`

Mark's three items after the CDR packet was drafted (verdict still
held; the round lands inside the packet's scope):

- **The user icon grew:** icon-sm (24px hit / 12px glyph) → icon-lg
  (32px hit / 16px glyph), clearing the WCAG 2.2 AA 24px floor with
  room. The e2e pins the RENDERED bounding box > 24px — it captures
  "bigger than the old icon" and the a11y floor without over-specifying
  the class.
- **Sign out moved into the icon's menu:** the app's plain radix
  Popover idiom (the same non-modal popup CapturePopover and
  ShortcutGuide use) rather than a new Menu primitive — radix already
  supplies the keyboard story (aria-expanded on the trigger, click-away
  and Escape dismiss, focus return). Two items: a Settings route link
  and a Sign out anchor. Menu content is role="dialog" with an
  accessible name and named link items (the axe scan of the OPEN menu
  demanded both).
- **API tokens moved onto a real settings page:** `/settings` →
  SettingsPage (Nav + "User Settings" heading + an API-tokens card as
  its only section, section-based for future settings). The guard is
  inherited from the server wall, not re-implemented: publicPath
  excludes /settings, the spaHandler serves the route, wallFetch
  redirects an expired session; an anonymous e2e row pins the wall on
  the route.

Gates: tsc; unit 488/488 (484 + 4: AccountMenu +1, SettingsPage +3);
lint at baseline; full e2e **87/87, 0 skipped** (84 + 3 account-menu
pins), re-run clean post-commit. Client code untouched.

What resisted: the signed-in signal rippled into five e2e sites
including auth.setup.ts (the suite-gating project) — all now read the
Account button; the token pin migrated from the menu to the settings
page flow (issue → plaintext once → dismiss → reload → list without
plaintext → revoke); the settings guard is a server behavior no vitest
can exercise, so the unit test pins the route's surface and the e2e
pins the guard anonymous-side.

Orchestrator independent re-runs at record time: fast gates 488/488,
tsc, lint at baseline; full e2e independently re-run at record time:
87/87 passed.
