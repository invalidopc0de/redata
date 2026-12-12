# Auth + per-user state — design (PDR form)

Slice: `auth`. Branch: `feature/row-plot`. Design drafted 2026-12-11
after Mark's direction-round cards; verdict held in `pdr.md`.

## The four product decisions (Mark, cards 2026-12-11)

1. **Full login wall.** Every application surface requires
   authentication; the demo stack and the whole e2e suite sit behind a
   login.
2. **Server-issued API tokens** for automation (e2e API calls, the
   python client): long-lived per-user tokens, not direct-grant and not
   a dev-only auth-off switch.
3. **Per-user state is server-side with a fresh start**: favorites,
   saved views, and hidden presets move to the server; the localStorage
   state in today's browsers is dropped at cutover (no import path).
4. **Group-tier roles land in this slice**: the RBAC the run-browser
   PDR deferred (its design.md carries the forward reference: "clear
   system ownership, which the RBAC slice's per-system roles and
   possible group-tier role inheritance need") is specified here.

## Identity

Keycloak is the demo OAuth provider (Mark) — and the family's one IdP:
the design kit's `iam/` stack runs a single Keycloak importing the
merged `marktronics` realm, every family app a client, so one login
carries across apps. redata's compose runs no Keycloak of its own; it
joins the stack's network as an external one and reaches it at the
internal origin, while browsers and tokens see the published one. The
Go server is the relying party: authorization-code flow with PKCE,
the library call verified at implementation (coreos/go-oidc v3 or its
current successor; a hand-rolled verifier is a no — token verification
is the one place this slice does not get to improvise).

Keycloak stays identity-only. A local `redata_auth_users` row is keyed
by the IdP `sub` claim; email and name are display data copied at login
and refreshed on it. Roles never live in Keycloak: they are local
tables, so authorization survives a provider swap.

## Sessions and the wall

Sessions are server-side rows in Postgres plus an HttpOnly, SameSite=Lax
cookie — revocable on logout and on role change, which a stateless
signed cookie is not. (Delegated; the server already owns Postgres.)

The wall covers every app route and the GraphQL endpoint: no session
cookie and no bearer token means a redirect to the login page (API
calls get 401). Delegated: `/docs` and the static assets stay public —
they carry no run data, and walling them buys nothing but login
friction. Snapshot links sit BEHIND the wall: a recipient logs in like
everyone else. That is a real consequence of the full wall — snapshot
sharing from phase 1 now shares a data setup, not open access — and it
is recorded here so it is not discovered later.

## API tokens

Per-user, opaque, shown once at issue, stored hashed (sha256 of the
token; there is no password store to reuse and no brute-force surface
to protect — the token is high-entropy and revocable). Accepted as
`Authorization: Bearer <token>` on every GraphQL request; no scopes in
v1 (a token is the user's full access). Issue and revoke live in the
account menu; the python client takes a token from `REDATA_TOKEN` or
`Client(token=...)` and surfaces 401 as an auth error.

## Roles

Three roles, scoped to a system or a group; a group-tier role inherits
down the recursive group subtree, and a per-system role overrides the
inherited one for that system:

| role | can |
|------|-----|
| viewer | read everything the wall lets them reach |
| editor | viewer + writes scoped to their systems: annotations, run create / rename / properties |
| admin | editor + role management, run delete, tag management anywhere |

Reads are open to any logged-in user (the wall is the read gate);
roles gate writes and management. This amends REQ-ann.manage's "any
user manages any tag" to author-or-admin, recorded as a proposed
amendment in the requirements changelog.

Admin seeding: `REDATA_ADMIN_EMAIL` in compose names the first admin;
unset, the first Keycloak login becomes admin (dev convenience, noted
in the deploy docs).

Role management UI (the soft scope edge of "roles now"): a Roles panel
on the run browser, visible to admins only — a role dropdown per group
and per system row, group rows showing the inherited-role state. No
standalone user-administration page in v1 (there are no user accounts
to manage beyond roles; users appear by logging in).

## Per-user state

One `redata_auth_state` row per user holding the jsonb bundle
(favorites order, saved views, hidden preset names). A jsonb row is the
v1 shape: single writer per user, whole-state reads, no query patterns
that would earn tables. Favorites and views become authenticated
GraphQL queries and mutations; the frontend drops its localStorage
persistence entirely (fresh start, decision 3).

## E2E and the suite

The wall makes every existing spec auth-aware, so the auth fixture
lands in the same commit as the wall, not after it: one Keycloak login
per Playwright worker, persisted as storageState; API-level setups take
a server-issued token from a GraphQL mutation run as the seeded admin.
The suite is green again at the end of the first commit, not at the end
of the slice. New auth e2e: login and logout flows, wall redirect,
token issue / revoke / 401, role enforcement (an editor on one system
cannot write another's runs), and per-user state isolation between two
users.

## Commit sequence

1. Migration (users, sessions, tokens, roles, state) + OIDC RP + wall
   + login/logout UI + e2e fixture + Keycloak compose service.
2. API tokens: issue / revoke / middleware + python client auth.
3. RBAC: enforcement in resolvers + Roles panel + the ann.manage
   amendment.
4. Per-user state move + localStorage removal in the frontend.
5. Docs, REQ status flips, CDR packet.

## Delegated decisions (veto-able)

- Docs and static assets public behind the wall.
- Server-side session rows over stateless signed cookies.
- sha256 token hashing, no scopes, tokens are full user access.
- Role set viewer / editor / admin and the write-scoping matrix above.
- jsonb state row over per-feature tables.
- Admin seeding by env email, first-login fallback in dev.
- Keycloak release pin and realm file location (verified at
  implementation, as the parquet-go verdict was).

## Risks and consequences recorded

- The 69/69 e2e suite breaks at the wall commit unless the fixture
  lands with it (sequence above handles it).
- The python client gains an auth surface; its pytest baseline grows.
- Role management UI is the scope edge of "roles now"; a standalone
  user-administration page stays deferred.
- Keycloak adds a moving part to the dev stack (compose boot time and
  one more service to keep healthy).

## Amendment — RBAC management moves to its own admin page (Mark, 2026-12-12)

Mark, looking at the shipped board: "why are the 'Roles' at the bottom
of the runs page? This should probably be in it's own admin page (all
the RBAC stuff probably should)."

The judgment call that put the Roles panel on the run browser scoped
management to where roles are scoped; Mark's direction replaces it:

- A dedicated **/admin** route, instance-admin-only (the wall redirects
  or rejects everyone else, pinned in e2e), reachable from a nav tab
  that renders for admins only.
- Two sections in v1: **Roles** (the moved panel: group and system rows
  with role dropdowns and inherited-state provenance) and **Users**
  (the `users` query already exists: email, name, instance role) — the
  page is where future RBAC lands, including the planned richer model
  in the test-plan's REQ-auth.rbac row (global vs system tiers,
  device-approval routing) when it earns its slice.
- The run browser keeps ENFORCING roles and loses MANAGING them; the
  Roles panel and its e2e pins move to /admin whole.
- Queue position: after the artifacts implementation, before the
  offense-anchors round.
