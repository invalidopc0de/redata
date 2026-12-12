<div align="center">

  <h1>re:Data</h1>

  <p>
    A self-hosted, centralized data store for hardware test data — runs,
    timeseries telemetry, and the plots and citations review teams build
    from them.
  </p>

  <h4>
      <a href="http://localhost:8080">View Demo</a>
    <span> · </span>
      <a href="http://localhost:8080/docs">Documentation</a>
    </h4>
</div>

<br />

<!-- Table of Contents -->
# Table of Contents

- [About the Project](#about-the-project)
  * [The three review phases](#the-three-review-phases)
  * [Tech Stack](#tech-stack)
  * [Features](#features)
- [Getting Started](#getting-started)
  * [Prerequisites](#prerequisites)
  * [Installation](#installation)
  * [Running Tests](#running-tests)
  * [Run Locally](#run-locally)
  * [Deployment](#deployment)
- [Usage](#usage)
- [Documentation](#documentation)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)
- [Contact](#contact)
- [Acknowledgements](#acknowledgements)


<!-- About the Project -->
## About the Project

re:Data is a self-hosted, centralized data store for hardware test data —
rocket-engine test campaigns, HITL rigs, flight data. It records runs and
their metadata, ingests high-volume telemetry (Parquet into a
Trino/Iceberg/SeaweedFS lakehouse), and lets engineers explore, plot, and
cite that data; binary artifacts, logs, and the automation surfaces follow
the roadmap. The name is a play on the email subject line: someone forwards
you a note about *data*, and you have to go look at it. re:Data is where you
go look at it. A single Go server serves the web UI, the GraphQL API, and
the documentation site from one origin; the system map lives in
[docs/architecture.md](docs/architecture.md).

### The three review phases

Hardware test data moves through three review phases, and re:Data must
support all three — they happen at the same time, across different vehicles
and teams. This section is product direction, not a feature list: what
exists and is verified today is described by `docs/` (requirements, user
stories, test plan, design records) and the docs site, which are the
contract.

1. *Exploratory review.*  Early in a campaign the shape of the data is
   unknown; engineers plot it and annotate manually to see "what the system
   did," then distill their findings into a review document with screenshots
   and links to plots rendered in re:Data.  Implemented by the timeseries
   slice: the `/explore` page is a **row stack** — channel groups on their
   own auto-scaled axes in the spirit of Surfer / QuestaSim Wave lanes, with
   a shared cursor and zoom lens, per-channel visibility toggles, per-row
   fold and focus, keyboard shortcuts, and a run navigator — plus
   deep-linkable plot **snapshots** and the RunInfo telemetry section. The
   **run browser** (scheduled next) turns the runs surface into a two-pane
   master-detail so an engineer finds a recent flight or HITL run in one
   glance across 50+ systems.

2. *Automated review.*  Manual checks become routine: engineers develop their
   checks of channels against a source of truth (vehicle configuration,
   mission parameters).  re:Data then behaves like a CI tool for data — a run
   completes, analysis jobs kick off automatically, and their results
   (annotations, calculated channels, report files) plus pass/fail criteria
   are stored back with the run.  The Python client library is this phase's
   foundation — v1 has shipped (live-push recording + a GraphQL-hiding query
   API); the phase-2 objects build on it.

3. *Long-term trends.*  The data-analyst stage: query across many runs
   (typically selected by properties) for variance and trend analysis
   ("what was the variance in performance of this controller?").  re:Data
   should need nothing special here beyond a solid API and client library —
   the cross-run `series` query and property-filtered run lists already
   provide the primitives.

Known direction gaps (deliberately not built yet): calculated channels,
report files, pass/fail criteria, and analysis-job triggers. The schema and
API are meant to carry these without rework — treat their absence as
roadmap, not as bugs to fix ad hoc. (Annotations were a gap once; they are
now a scheduled slice — see the roadmap.)

### Tech Stack

<details>
  <summary>Client</summary>
  <ul>
    <li><a href="https://react.dev/">React 19</a></li>
    <li><a href="https://www.typescriptlang.org/">TypeScript</a></li>
    <li><a href="https://vite.dev/">Vite</a></li>
    <li><a href="https://tailwindcss.com/">Tailwind CSS</a></li>
    <li><a href="https://base-ui.com/">Base UI</a> (component primitives)</li>
    <li><a href="https://github.com/leeoniya/uplot">uPlot</a> (plotting)</li>
    <li><a href="https://urql.dev/">urql</a> + <a href="https://graphql.org/">GraphQL</a></li>
    <li><a href="https://reactrouter.com/">React Router</a></li>
  </ul>
</details>

<details>
  <summary>Server</summary>
  <ul>
    <li><a href="https://go.dev/">Go</a></li>
    <li><a href="https://gqlgen.com/">gqlgen</a> (GraphQL server)</li>
    <li><a href="https://github.com/jackc/pgx">pgx</a> (PostgreSQL driver)</li>
    <li><a href="https://trino.io/">Trino</a> Go client</li>
    <li><a href="https://min.io/">MinIO client</a> (S3)</li>
    <li><a href="https://github.com/parquet-go/parquet-go">parquet-go</a></li>
    <li><a href="https://github.com/pressly/goose">goose</a> (migrations)</li>
  </ul>
</details>

<details>
  <summary>Database</summary>
  <ul>
    <li><a href="https://www.postgresql.org/">PostgreSQL 14</a> (metadata + the Iceberg JDBC catalog)</li>
    <li><a href="https://trino.io/">Trino</a> (query engine / Iceberg writer)</li>
    <li><a href="https://iceberg.apache.org/">Apache Iceberg</a> (warehouse tables)</li>
    <li><a href="https://seaweedfs.com/">SeaweedFS</a> (S3: staged uploads + the warehouse)</li>
  </ul>
</details>

<details>
  <summary>DevOps</summary>
  <ul>
    <li><a href="https://www.docker.com/">Docker</a> + <a href="https://docs.docker.com/compose/">Compose</a></li>
    <li><a href="https://kubernetes.io/">Kubernetes</a> + <a href="https://kustomize.io/">Kustomize</a></li>
    <li><a href="https://skaffold.dev/">Skaffold</a> + <a href="https://minikube.sigs.k8s.io/">Minikube</a></li>
    <li><a href="https://pre-commit.com/">pre-commit</a> (git hooks)</li>
  </ul>
</details>

<details>
  <summary>Python client</summary>
  <ul>
    <li><a href="https://www.python.org/">Python</a> 3.11+</li>
    <li><a href="https://www.python-httpx.org/">httpx</a></li>
    <li><a href="https://arrow.apache.org/">pyarrow</a> (pandas as an optional extra)</li>
  </ul>
</details>

### Features

What exists and is verified today is the docs site's contract; the headline
surfaces:

- **Run management** — create, rename, and delete runs with key/value
  properties; systems keep an immutable association with their runs
  (browser UI + GraphQL API).
- **Timeseries ingest** — Parquet uploads through the browser UI, a REST
  endpoint, or the Python client; an async job pipeline loads them into the
  Trino/Iceberg/SeaweedFS lakehouse, and a run's channel table widens
  additively as files arrive.
- **Streams and qualified channels** — runs → streams → channels with
  `<stream>.<channel>` identities, collision pre-checks that fail loud
  before load, and message-level dedup (first-writer-wins).
- **Explore and plot** — the row stack: channel-group rows on auto-scaled
  axes with a shared cursor and zoom lens, per-channel visibility toggles,
  per-row fold and focus, keyboard shortcuts, and a run navigator — on a
  microsecond-precision time axis, with pixel-density plot resolution.
- **Plot snapshots** — immutable short-code citations that reproduce a
  specific plot; replay them as an exploration baseline and branch from
  them.
- **Cross-run analysis primitives** — property-filtered run lists and
  `series` queries across runs.
- **Python client** — live-push sessions with blocking backpressure, file
  and DataFrame upload, and a query API that hides GraphQL
  ([clients/python](clients/python)).
- **One origin** — the server serves the web UI, the GraphQL API (`/query`,
  playground at `/playground`), and the docs site (`/docs`) from a single
  process and image.


<!-- Getting Started -->
## Getting Started

### Prerequisites

- **Docker** — the Compose stack runs everything re:Data needs.
- **Go 1.27+** — the server module (`redata-server/`).
- **bun 1.4+** — the frontend (`redata-frontend/`).
- **Node.js 22+ and yarn 1.x** — only for the docs site (`docs/site/`); the
  Docker image build supplies the matching yarn via corepack.

### Installation

Clone the project and build the server binary and the frontend dist:

```bash
git clone https://github.com/invalidopc0de/redata.git
cd redata
make build
```

`make help` lists the full target set; the Makefile interface follows the
family repo standard (the marktronics design kit, private).

### Running Tests

```bash
make test    # Go unit tests + frontend vitest; no external services
```

- Go integration tests activate with `REDATA_TEST_POSTGRES_URL` pointing at
  a PostgreSQL 14.
- Browser e2e (Playwright) runs against a live stack: `make docker-up`,
  then `make e2e`. `REDATA_E2E_BASE_URL` overrides the default
  `http://localhost:8080`.
- The Python client's suite runs with `pytest` from `clients/python/`
  (integration activates with `REDATA_TEST_SERVER_URL`).

### Run Locally

Identity is the family IAM: one Keycloak serving every family app — the
design kit's `iam/` stack, its own compose project, published at
http://localhost:8180 with the `marktronics` realm. Start it before the
app stack (the server discovers the IdP at boot); the stack joins its
`family-iam` network. Sign in once at any family app as `demo` and the
others pick up the same IdP session.

The full local stack — server, PostgreSQL (metadata + the Iceberg JDBC
catalog), SeaweedFS (S3: staged uploads + the Iceberg warehouse), and
Trino (pinned to the live-verified 484) — comes up with:

```bash
make docker-up
```

The app answers at [http://localhost:8080](http://localhost:8080): the web
UI, the GraphQL endpoint (`/query`, playground at `/playground`), and the
docs at `/docs`, from one origin. The UI sits behind the OIDC wall —
anonymous navigation parks on `/login`; sign in with the family demo
credentials, `demo` / `demo` (the family realm's role users `pilot` and
`copilot` carry the same password). The instance admin seeds from
`REDATA_ADMIN_EMAIL` — the compose names `pilot@redata.example` — and on a
fresh stack, until an admin grants tiers on tags, writes beyond snapshot
capture and personal state are admin-only. The dev environment is
self-contained: the full timeseries pipeline runs in the stack. SeaweedFS
runs in open-auth dev mode; the server's S3 credentials are accepted
as-is. Host ports are overridable via a local `.env` (see `.env.example`):

| Service                            | Address                     |
| ---------------------------------- | --------------------------- |
| re:Data app (UI + API + /docs)     | http://localhost:8080       |
| PostgreSQL                         | localhost:5432              |
| Trino HTTP                         | localhost:8889              |
| SeaweedFS S3                       | localhost:8333              |

To iterate on the server without the container, run it on the host against
the same services:

```bash
make db-up    # postgres only
make run      # builds, then runs the server against the local services
```

`make run` needs PostgreSQL; for the timeseries endpoints also bring up
Trino and SeaweedFS (`docker compose -p redata up -d postgres trino seaweedfs`).
For frontend iteration, `make web-dev` runs the vite dev
server (port 5173, proxying to a server on :8080; override the proxy target
with `REDATA_DEV_PROXY`). The docs site has its own dev server:
`make docs-install && make docs-serve` (http://localhost:3013).

A Kubernetes dev loop exists alongside the Compose stack: set up
[minikube](https://minikube.sigs.k8s.io/docs/start/), install
[skaffold](https://skaffold.dev/docs/install/#standalone-binary), then
`skaffold build` (build the images), `skaffold run` (run the stack), or
`skaffold dev` (watch the source and rebuild automatically). `skaffold run`
port-forwards the server to http://localhost:18090 — the conventional re:Data
dev port, since :8080 is commonly taken on dev hosts; point the frontend dev
proxy at it with `REDATA_DEV_PROXY=http://localhost:18090`.

### Deployment

The [Dockerfile](Dockerfile) builds a single image — the Go server, the
frontend dist, and the docs site — served from one origin on port 8080. The
`k8s/` manifests (Kustomize) and `skaffold.yaml` deploy the same stack to
Kubernetes/minikube.

NOTE: The example setup in `k8s/` uses hard-coded secrets (access keys,
etc). These are purely for development purposes and should be changed for a
production setup.


<!-- Usage -->
## Usage

The user guide walks from an empty stack to a plotted run:

- [Getting started](docs/site/docs/guide/getting-started.md) — bring up the
  stack, create a run, ingest timeseries, and plot it.
- [Managing runs](docs/site/docs/guide/managing-runs.md) — run properties
  and lifecycle.
- [Ingesting timeseries](docs/site/docs/guide/ingesting-timeseries.md) —
  the three upload paths and the job pipeline.
- [Exploring & plotting](docs/site/docs/guide/exploring-and-plotting.md) —
  the row stack, zoom, and snapshots.
- [The Python client](docs/site/docs/guide/python-client.md) — live push,
  file/DataFrame upload, and the query API.

Scripted ingest and queries look like this (full API reference in
[clients/python/README.md](clients/python/README.md)):

```python
from redata import Client

c = Client("http://localhost:8080")
run = c.run("static-fire-1")
```

Given the author's familiarity with rocket testing, the example use cases
are a little biased:

**Rocket engine test campaign.** A campaign typically consists of a series
of tests that run for a few seconds or minutes and are then reviewed by a
team afterward. The data is timeseries periodic telemetry, system logs, and
video of the test. Engine tests are experiments, with the goal of learning
how the engine performs, with the outcome frequently unknown — much of the
review is done by humans manually looking at the data to understand how the
system behaved. That is exactly the exploratory phase re:Data's row stack
serves.

**Hardware-in-the-loop (HITL) testing.** HITL closes the loop: the rack
under test runs against a simulated (or live) environment in real time, and
the question is always how the system responded, moment by moment. Sessions
are short and frequent — dozens a day — so discovery is date-and-system
driven ("today's HITL loops at Rack A2") and review happens while the iron
is hot. re:Data's fit: the Python client pushes each session as it records,
the row stack plots the loop's channels side by side on shared time, and
the run browser's recent-runs list and saved views keep yesterday's session
one click away.

**Flight data recording.** FDR is the opposite shape: long, continuous
recordings of a flight or range mission, reviewed as campaigns and compared
across many flights. Individual runs are large — hours of high-rate
telemetry at microsecond precision — and the questions are longitudinal:
variance in a unit's performance across missions, drift of a parameter
across a campaign. re:Data's fit: the lakehouse holds the volume, the
cross-run `series` query and property-filtered run lists provide the trend
primitives, and plot snapshots let a review document cite an exact moment
of a flight.


<!-- Documentation -->
## Documentation

The user-facing docs live in `docs/site` as a Docusaurus site and are
treated as a **contract**: they describe only features that exist and are
verified to work, each with its verification status. See the
[docs policy](docs/site/docs/docs-policy.md) for the rules. Engineering docs
(requirements, user stories, test plan, design proposals) live alongside in
`docs/`.

The built site ships inside the Docker image and is served same-origin at
`/docs` (`REDATA_DOCS_DIR`) — the app header's **Docs** link opens it, so
the docs always match the running build. To preview locally:

```bash
make docs-install
make docs-serve    # http://localhost:3013
```

Keeping it honest: any change to behavior updates the docs in the same
branch. After changing the GraphQL schema, regenerate the frontend types
with `bun run codegen` in `redata-frontend/`; the docs site syncs the
schema automatically (`sync-schema` runs on its install, serve, and build).


<!-- Roadmap -->
## Roadmap

Ordered by the three review phases (see
[About](#the-three-review-phases)); each item becomes its own slice (stories
→ PDR → design) before implementation. Requirement IDs cite
`docs/requirements.md`; ordering per Mark Saunders, 2026-12-05: finish phase
1, then the Python client (auth-aware, against the still-open server), then
the auth slice, then the phase-2 objects. (2026-12-10: the run browser was
pulled in ahead of annotations.)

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


<!-- Contributing -->
## Contributing

re:Data is a single-maintainer project — there is no contributor pipeline
yet. The [AGENTS.md](AGENTS.md) documents how development actually runs:
the agent-assisted workflow, the design kit
(`~/Projects/marktronics-design`, private), and the merge gates. Kit-managed
frontend files (`redata-frontend/src/components/ui|shell/` and friends) are
synced from the design kit and never hand-edited — `make design-check`
verifies before a merge.

House rules:

- Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#summary)
  for commit messages; the git hook enforces the type prefixes (`fix`,
  `feat`, `chore`, `build`, `docs`).
- The primary branch is `master`, and merges are fast-forward-only: when a
  branch has diverged, rebase it instead of creating a merge commit.
- Install the git hooks once per clone:

  ```bash
  pre-commit install
  pre-commit install --hook-type commit-msg
  ```


<!-- License -->
## License

Licensed under the MIT License. See [LICENSE](LICENSE) for more
information.


<!-- Contact -->
## Contact

Mark Saunders - [@invalidopc0de](https://github.com/invalidopc0de)

Project Link: [https://github.com/invalidopc0de/redata](https://github.com/invalidopc0de/redata)


<!-- Acknowledgements -->
## Acknowledgements

Useful resources and libraries used in this project:

- [Go](https://go.dev/), [gqlgen](https://gqlgen.com/),
  [pgx](https://github.com/jackc/pgx), [parquet-go](https://github.com/parquet-go/parquet-go)
  — the server
- [PostgreSQL](https://www.postgresql.org/), [Trino](https://trino.io/),
  [Apache Iceberg](https://iceberg.apache.org/),
  [SeaweedFS](https://seaweedfs.com/) — the data layer
- [React](https://react.dev/), [Vite](https://vite.dev/),
  [Tailwind CSS](https://tailwindcss.com/), [Base UI](https://base-ui.com/),
  [uPlot](https://github.com/leeoniya/uplot), [urql](https://urql.dev/) —
  the frontend
- [Docusaurus](https://docusaurus.io/) — the docs site
- [httpx](https://www.python-httpx.org/) and
  [pyarrow](https://arrow.apache.org/) — the Python client
- [Playwright](https://playwright.dev/), [Vitest](https://vitest.dev/),
  [pytest](https://docs.pytest.org/) — testing
- [Docker Compose](https://docs.docker.com/compose/),
  [Skaffold](https://skaffold.dev/), [Minikube](https://minikube.sigs.k8s.io/) —
  the local stacks
- README structure based on the
  [awesome-readme-template](https://github.com/Louis3797/awesome-readme-template)
