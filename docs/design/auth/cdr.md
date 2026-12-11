# Auth — CDR packet

Verdict HELD as of 2026-12-11. The slice is implemented and gated; the
verdict is Mark's.

## The commit chain

| commit | content | e2e | unit | client |
|--------|---------|-----|------|--------|
| `c04b443` | wall + OIDC RP + sessions + fixture + Keycloak | 73/73 | 483 | — |
| `03fca26` | API tokens + client bearer + logout completion | 77/77 | 485 | 90/90 |
| `e49a45f` | RBAC enforcement + Roles panel + tag amendment | 81/81 | 488 | — |
| `07b615e` | per-user state move + localStorage deletion | 84/84 | 484 | — |

Migrations 00013 (users, sessions, tokens, roles, state), 00014
(session id_token_hint), 00015 (tag authorship). Every gate re-run
independently by the orchestrator at each landing; the register
(`review.md`) carries the per-commit evidence and the resisted list.

## Verification evidence highlights

- Anonymous `/explore` 302s to the wall; anonymous `/query` 401s;
  `/docs` and `/login` public; the S256 challenge leaves for Keycloak.
- The bootstrap → issue → bearer → list-without-plaintext → revoke → 401
  chain proved live over curl; the demo script loads pf07-flight-v6
  (3.67M rows, 52 channels, typed checks PASS) through a token.
- Logout both directions: RP-initiated end_session with the stored
  id_token_hint (Keycloak 26 parks on a confirmation screen without it),
  and back-channel revocation proven from a second context.
- Role denial carries its reason verbatim into the existing UI
  idiom; the python client raises AuthenticationError on 401.
- State isolation between pilot and copilot pinned in e2e; a planted
  pre-cutover localStorage payload changes nothing (fresh start).

## Addendum: the post-packet UI round

`d2d8a47` (night, 2026-12-11) lands inside this packet's scope: the
user icon grew to a 32px hit target, Sign out moved into the icon's
popover menu, and API tokens moved onto a real `/settings` page whose
guard is inherited from the server wall. Gates at landing: unit 488/488,
e2e 87/87, independently re-run by the orchestrator. See review.md's
"Post-packet UI round" section.

## For the verdict

1. The slice verdict itself.
2. Ratify or amend the matrix interpretations the design left implicit
   (register, commit-3 section): snapshot capture and system creation
   fall to the admin tier; pre-RBAC tags (NULL author) are admin-only;
   the tag author is role-independent; role management is
   instance-admin-only; the bootstrap subject is exempt from checks.
3. On pass, the six REQ-auth.* rows flip approved → implemented.

## Held for later slices

- Token scopes and per-token permission narrowing.
- A standalone user-administration page (v1 manages roles only).
- Per-feature state tables if the jsonb bundle outgrows itself.
- Scoped role management (instance-admin-only today).
- E2E rows for group-tier inheritance once group CRUD ever lands
  (unit-pinned until then; the tree ships empty in v1).
- The design's fixture sentence "API-level setups take a server-issued
  token" — not implemented; commit 2's pin 3 (bearer walks a cookie-less
  context through wall AND page) covers the headless path.
- The star's keyboard path (the run-browser register's trade-off).

## Operational notes that outlive the slice

- Each Keycloak recreation orphans auth subjects; the users table grows
  until cleaned (one cleanup landed with commit 3; the `me { subject }`
  fixture design is recreation-proof).
- Realm import needs `--force-recreate`, not `restart` — a restart
  silently skips the import and keeps a stale client.
- `REDATA_BOOTSTRAP_TOKEN` is dev-stack-only (documented in
  `.env.example`; the local `.env` carries one and is git-ignored).
- `redata-test-pg` on :55432 is the repo's documented test postgres;
  integration suites run against it, not the dev DB.
