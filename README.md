What is re:Data?
===============

re:Data is a centralized data storage service for hardware test data.  The goal is to
provide a self-hosted service where users can store and retrieve binary data,
timeseries data, logs, etc.

The three phases of data review
===============================

Hardware test data moves through three review phases, and re:Data must support
all three — they happen at the same time, across different vehicles and
teams.  This section is product direction, not a feature list: what exists and
is verified today is described by `docs/` (requirements, user stories, test
plan, design records) and the docs site, which are the contract.

1. *Exploratory review.*  Early in a campaign the shape of the data is
   unknown; engineers plot it and annotate manually to see "what the system
   did," then distill their findings into a review document with screenshots
   and links to plots rendered in re:Data.  Implemented by the timeseries
   slice: the `/explore` page (channel tree, plotting, series re-query at a
   zoomed range) and the RunInfo telemetry section.

2. *Automated review.*  Manual checks become routine: engineers develop their
   checks of channels against a source of truth (vehicle configuration,
   mission parameters).  re:Data then behaves like a CI tool for data — a run
   completes, analysis jobs kick off automatically, and their results
   (annotations, calculated channels, report files) plus pass/fail criteria
   are stored back with the run.  The Python client library is this phase's
   foundation; it is not written yet.

3. *Long-term trends.*  The data-analyst stage: query across many runs
   (typically selected by properties) for variance and trend analysis
   ("what was the variance in performance of this controller?").  re:Data
   should need nothing special here beyond a solid API and client library —
   the cross-run `series` query and property-filtered run lists already
   provide the primitives.

Known direction gaps (deliberately not built yet): annotations, calculated
channels, report files, pass/fail criteria, and analysis-job triggers.  The
schema and API are meant to carry these without rework — treat their absence
as roadmap, not as bugs to fix ad hoc.

Development
===========

re:Data uses skaffold and minikube to do local development.  To get started:

1. Setup minikube (https://minikube.sigs.k8s.io/docs/start/)
2. Install skaffold (https://skaffold.dev/docs/install/#standalone-binary)
3. Install pre-commit (https://pre-commit.com)
4. Run `pre-commit install --hook-type commit-msg` to install git precommit hooks

To build the required images run: `skaffold build`

To run a development environment run: `skaffold run`

Skaffold also includes ability to watch the source code and trigger rebuilds
automatically.  This can be done with: `skaffold dev`

NOTE: The example setup in `/k8s` uses hard-coded secrets (access keys, etc).  These
are purely for development purposes and should be changed for a production setup.

NOTE: The dev environment is self-contained: Postgres (metadata + the Iceberg
JDBC catalog), SeaweedFS (S3: staged uploads + the Iceberg warehouse), Trino
(pinned to the live-verified 484), and the re:Data server — the full timeseries
pipeline runs in-cluster. SeaweedFS runs in open-auth dev mode; the re:Data
server's S3 credentials are accepted as-is. `skaffold run` port-forwards the
server to http://localhost:18090 (override the frontend dev proxy with
`REDATA_DEV_PROXY`). The `deploy/` directory holds the equivalent Docker
Compose setup (`docker-compose.yml`) used for backend live-verification.

Style
=====

- Please use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#summary) for commit messages

Roadmap
=======

Ordered by the three review phases above; each item becomes its own slice
(stories → PDR → design) before implementation. Requirement IDs cite
`docs/requirements.md`; ordering per Mark Saunders, 2026-12-05: finish
phase 1, then the Python client (auth-aware, against the still-open
server), then the auth slice, then the phase-2 objects.

**Phase 1 — exploratory review** (the workflow in use today)

- [x] Run management (create/update/delete)
- [x] Run key/value properties
- [x] Timeseries Parquet upload
- [x] Timeseries data plotting (`/explore`, slice 2)
- [x] Deep-linkable plot state — shipped as plot snapshots: immutable
      short-code citations that reproduce a specific plot (REQ-ts.plot-link,
      CDR 2026-12-06)
- [ ] Logs handled specially + video (after raw-file artifacts exist)

**Phase 2 — automated review** ("CI for data")

- [x] Python client v1 — live-push recording + query API; the phase-2/3
      foundation, recorder *and* analysis-driver (REQ-ts.python-client)
- [ ] Raw file artifacts per run — upload/store/list/download
      (REQ-artifact.manage; grows the "Blob data" item below)
- [ ] Run review statuses — pass/fail + details recorded with the run
      (REQ-review.status; "Automated tool support (Run badges)")
- [ ] Webhooks on run lifecycle events — integrate with existing CI
      (REQ-automation.webhooks)
- [ ] Turnkey kubernetes-native analysis jobs — the no-existing-CI option
      (REQ-automation.turnkey-jobs)
- [ ] Derived channels — computed from existing data, same channel surface
      (REQ-ts.derived-channel)
- [ ] Streams + time domains — data-model direction (REQ-stream.*):
      runs → streams → channels, one packet = one aligned sample, generic
      time domains, user-picked plot axis. Unscheduled, but current and
      planned schemas must not design it out; calculated channels depend on
      it for sample alignment

**Phase 3 — long-term trends**

- [x] Cross-run `series` queries + property-filtered run lists (the
      primitives; re:Data needs nothing special beyond these)
- [ ] Client-side trend-analysis tooling (rides on the Python client)

**Cross-phase ingest/storage**

- [ ] Timeseries CSV upload (stays open; Parquet-only for now)
- [ ] Blob data upload/download (grows into REQ-artifact.manage; logs/video
      special-cased later)

**Auth & access (cross-cutting — planned; sequence: after client v1, before
the phase-2 objects)**

- [ ] OpenID-based RBAC — a global admin (server-wide settings) above
      per-system roles (system admin, data writer, reviewer, viewer); device
      approvals: device admins org-wide + system admins for their own system
      (REQ-auth.rbac)
- [ ] Human SSO login — OIDC only; SAML bridged at the IdP layer (Keycloak in
      front); Keycloak runs in skaffold as the test provider (REQ-auth.sso)
- [ ] Service-user enrollment — Tailscale-style: registration token → device
      ID → request → approval (or auto-approve; the device is assigned to
      its system at first approval); scoped, revocable, offline-retry-tolerant
      (REQ-auth.service-identities)
- [ ] Admin dashboard — device approvals, revocation, audit log, and the
      global admin's server-wide settings (REQ-admin.dashboard)
- [ ] Audit log of state-changing actions (REQ-security.audit-log)
- [ ] Deployment-configurable enforcement — dev stays open, production
      enforces; the Python client v1 ships auth-aware before this lands
      (REQ-auth.enforcement)

Documentation
=============

The user-facing docs live in `/docs/site` as a Docusaurus site and are
treated as a **contract**: they describe only features that exist and are
verified to work, each with its verification status. See the
[docs policy](docs/site/docs/docs-policy.md) for the rules. Engineering docs
(requirements, user stories, test plan, design proposals) live alongside in
`/docs`.

The built site ships inside the Docker image and is served same-origin at
`/docs` (`REDATA_DOCS_DIR`) — the app header's **Docs** link opens it, so
the docs always match the running build.

To preview locally:

```sh
cd docs/site
yarn install
yarn start   # http://localhost:3000/docs/
```

Keeping it honest: any change to behavior updates the docs in the same
branch. After changing the GraphQL schema, regenerate the derived
artifacts: `bun run codegen` in `redata-frontend/` and `yarn sync-schema` in
`docs/site/`.


Example Use Cases
=================

*Given the author's familiarity with rocket testing, these use cases are a little
biased 🚀

***Rocket Engine Test Campaign***

A rocket engine test campaign typically consists of a series of tests that run for a
few seconds/minutes and then are reviewed by a team afterward.

*What data is produced?*

Typical data includes timeseries periodic telemetry, system logs, and video data of the
test.

*How is the data used?*

Engine tests are experiments, with the goal of learning how the engine performs, with the
outcome frequently unknown.  Much of this data review is done by humans manually looking
at the data to understand how the system behaved.

***Hardware-In-The-Loop (HITL) Testing***

TODO


***Flight Data Recording***

TODO
