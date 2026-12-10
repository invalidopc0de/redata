# re:Data

re:Data is a self-hosted, centralized data store for hardware test data —
rocket-engine test campaigns, HITL rigs, flight data. It records runs and
their metadata, ingests high-volume telemetry (Parquet into an Iceberg
lakehouse), and lets engineers explore, plot, and cite that data. The name
is a play on the email subject line: someone forwards you a note about
*data*, and you have to go look at it. re:Data is where you go look at it.

What exists and is verified today is described by [`docs/`](docs)
(requirements, user stories, test plan, design records) and the docs site
(served same-origin at `/docs` from the running build) — those are the
contract; this README is the front door.

## The three phases of data review

Hardware test data moves through three review phases, and re:Data must
support all three — they happen at the same time, across different vehicles
and teams. This section is product direction, not a feature list.

1. *Exploratory review.* Early in a campaign the shape of the data is
   unknown; engineers plot it and annotate manually to see "what the system
   did," then distill their findings into a review document with screenshots
   and links to plots rendered in re:Data. Implemented by the timeseries
   slice: the `/explore` page is a **row stack** — channel groups on their
   own auto-scaled axes in the spirit of Surfer / QuestaSim Wave lanes, with
   a shared cursor and zoom lens, per-channel visibility toggles, per-row
   fold and focus, keyboard shortcuts, and a run navigator — plus
   deep-linkable plot **snapshots** and the RunInfo telemetry section. The
   **run browser** (scheduled next) turns the runs surface into a two-pane
   master-detail so an engineer finds a recent flight or HITL run in one
   glance across 50+ systems.
2. *Automated review.* Manual checks become routine: engineers develop their
   checks of channels against a source of truth (vehicle configuration,
   mission parameters). re:Data then behaves like a CI tool for data — a run
   completes, analysis jobs kick off automatically, and their results
   (annotations, calculated channels, report files) plus pass/fail criteria
   are stored back with the run. The Python client library is this phase's
   foundation — **v1 has shipped** (live-push recording + a GraphQL-hiding
   query API); the phase-2 objects build on it.
3. *Long-term trends.* The data-analyst stage: query across many runs
   (typically selected by properties) for variance and trend analysis
   ("what was the variance in performance of this controller?"). re:Data
   should need nothing special here beyond a solid API and client library —
   the cross-run `series` query and property-filtered run lists already
   provide the primitives.

Known direction gaps (deliberately not built yet): calculated channels,
report files, pass/fail criteria, and analysis-job triggers. The schema and
API are meant to carry these without rework — treat their absence as
roadmap, not as bugs to fix ad hoc. (Annotations were a gap once; they are
now a scheduled slice — see the roadmap.)

## Development

Two paths to the same stack:

**Docker Compose — the fast local path.** `deploy/` holds the Compose setup:
Postgres (metadata + the Iceberg JDBC catalog), SeaweedFS (S3: staged
uploads + the Iceberg warehouse), Trino (pinned to the live-verified 484),
and the re:Data server — the full timeseries pipeline runs in-container.
`docker compose up -d --build redata` builds and serves; the frontend dev
server (`bun run dev` in `redata-frontend/`) proxies to it (override with
`REDATA_DEV_PROXY`). SeaweedFS runs in open-auth dev mode; the server's S3
credentials are accepted as-is.

**skaffold + minikube — the k8s path.**

1. Setup minikube (https://minikube.sigs.k8s.io/docs/start/)
2. Install skaffold (https://skaffold.dev/docs/install/#standalone-binary)
3. Install pre-commit (https://pre-commit.com)
4. Run `pre-commit install --hook-type commit-msg` to install git
   precommit hooks

To build the required images: `skaffold build`. To run the development
environment: `skaffold run` (it port-forwards the server to
http://localhost:18090). Skaffold also watches the source and triggers
rebuilds automatically: `skaffold dev`.

NOTE: The example setup in `/k8s` uses hard-coded secrets (access keys,
etc). These are purely for development purposes and should be changed for a
production setup.

## Style

- Please use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#summary)
  for commit messages — gitlint enforces the type prefixes (`fix`, `feat`,
  `chore`, `build`, `docs`).
- The primary branch is `master`, and merges are fast-forward-only: when a
  branch has diverged, rebase it instead of creating a merge commit.

## Roadmap

Ordered by the three review phases above; each item becomes its own slice
(stories → PDR → design) before implementation. Requirement IDs cite
`docs/requirements.md`; ordering per Mark Saunders, 2026-12-05: finish
phase 1, then the Python client (auth-aware, against the still-open
server), then the auth slice, then the phase-2 objects. (2026-12-10: the
run browser was pulled in ahead of annotations.)

**Phase 1 — exploratory review** (the workflow in use today)

- [x] Run management (create/update/delete)
- [x] Run key/value properties
- [x] Timeseries Parquet upload
- [x] Timeseries data plotting — the row stack (`/explore`): channel-group
      rows on auto-scaled axes, shared cursor + zoom lens with live gesture
      sync, per-channel visibility toggles, per-row fold/focus, keyboard
      shortcuts + quick guide, run navigator (CDR re-presentation pending)
- [x] Deep-linkable plot state — shipped as plot snapshots: immutable
      short-code citations that reproduce a specific plot (REQ-ts.plot-link)
- [ ] **Run browser** — the runs surface becomes a two-pane master-detail:
      a systems-group tree with runs under them plus filters (search, date,
      properties) on the left, run details on the right (REQ-runb.*;
      PDR passed — design frozen at `docs/design/run-browser/`)
- [ ] **Annotations** — tags at data points with key/value metadata,
      server-persisted and shared, embedded in snapshots (REQ-ann.*; scope
      round answered; design prep follows the run browser)
- [ ] Logs handled specially + video (after raw-file artifacts exist)

**Phase 2 — automated review** ("CI for data")

- [x] Python client v1 — live-push recording + query API; the phase-2/3
      foundation, recorder *and* analysis-driver (REQ-ts.python-client)
- [x] Streams — runs → streams → channels with fully qualified channel
      names and message-level dedup (REQ-stream.model; the stream-hierarchy
      slice)
- [ ] Time domains — generic multi-timestamp sample alignment
      (REQ-stream.time-domains; unscheduled direction — the model must not
      design it out)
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
      (REQ-auth.rbac). The run browser's SystemGroup tree (one system, one
      group) keeps ownership unambiguous — group-tier role inheritance stays
      possible for this slice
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

## Documentation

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

## Example use cases

*Given the author's familiarity with rocket testing, these use cases are a
little biased 🚀*

***Rocket engine test campaign***

A rocket engine test campaign typically consists of a series of tests that
run for a few seconds/minutes and then are reviewed by a team afterward.

*What data is produced?*

Typical data includes timeseries periodic telemetry, system logs, and video
data of the test.

*How is the data used?*

Engine tests are experiments, with the goal of learning how the engine
performs, with the outcome frequently unknown. Much of this data review is
done by humans manually looking at the data to understand how the system
behaved.

***Hardware-in-the-loop (HITL) testing***

HITL closes the loop: the rack under test runs against a simulated (or
live) environment in real time, and the question is always how the system
responded, moment by moment. Sessions are short and frequent — dozens a
day — so discovery is date-and-system driven ("today's HITL loops at Rack
A2") and review happens while the iron is hot. reData's fit: the Python
client pushes each session as it records, the row stack plots the loop's
channels side by side on shared time, and the run browser's recent-runs
list and saved views keep yesterday's session one click away.

***Flight data recording***

FDR is the opposite shape: long, continuous recordings of a flight or range
mission, reviewed as campaigns and compared across many flights. Individual
runs are large — hours of high-rate telemetry at microsecond precision —
and the questions are longitudinal: variance in a unit's performance across
missions, drift of a parameter across a campaign. reData's fit: the
lakehouse holds the volume, the cross-run `series` query and
property-filtered run lists provide the trend primitives, and plot
snapshots let a review document cite an exact moment of a flight.
