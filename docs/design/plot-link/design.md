# Plot Snapshots (plot-link) — Design Proposal

Status: In Review (PDR presented 2026-12-06)
Author: mark + Claude
Date: 2026-12-06
Design folder: `docs/design/plot-link/` — this document and the frozen `pdr.md` / `cdr.md` review records.

## Problem

Exploratory review (phase 1 of the three-phase model) ends with engineers
distilling findings into review documents **with links to reData plots**
(README, requirements vision). Today those links cannot exist: `/explore`
keeps the plot entirely in React state (`plotChannels` + `queriedRange`), so
a reload, a pasted URL, or a colleague's browser shows an empty workspace —
the review doc can only cite a screenshot, not a living plot, and a
screenshot goes stale the moment anyone asks "show me that thrust curve
again."

The scope round (Mark, 2026-12-06) fixed the shape of the fix:

- Snapshots are shared in **design reviews and official documentation** —
  "There should be no way to change the plot after it's been snapshot. This
  way links don't go stale years down the line."
- "The shared plot should look the same as when the user took the snapshot.
  Same ranges, same runs, same channels."
- Plot state is **not** encoded directly into the URL ("This will cause the
  URLs to become large"). Channel information is **stored in Postgres**
  behind a **short link code**; the link looks the information up.
- The address bar stays plain while working (**snapshot-only**): the URL only
  becomes meaningful when the user captures.
- RunInfo's "Explore these channels" deep-links into this flow too.

Done looks like: an engineer plots channels, clicks **Snapshot**, gets a
short URL; a reviewer opens that URL years later — same channels, same
range, same data — even if the run was renamed, deleted, or re-ingested
since.

## Requirements (see `docs/user-stories.md` and `docs/requirements.md`)

| Story / requirement IDs implemented | Notes |
| ----------------------------------- | ----- |
| US-ts.snapshot, US-ts.snapshot-view, US-ts.runinfo-explore | stories added 2026-12-06 (planned) |
| REQ-ts.plot-link (revised), REQ-ts.explore-deeplink | functional; plot-link text revised from "encode plot state in a URL" to immutable server-side snapshots (change log 2026-12-06) |
| REQ-db.migration-snapshots, REQ-api.graphql-snapshots | interface requirements added by this design's scope round |

Out-of-scope items for this feature live in `docs/requirements.md` under
"Out of scope" — notably: reusable layouts/presets (a snapshot *captures* a
plot, it is not a template), snapshot listing/management/deletion UI,
expiration, annotations (phase 2 — the payload leaves room without a format
revision), PNG/SVG export.

## Existing context

- **Explore page** (`redata-frontend/src/pages/Explore.tsx`): plot state is
  `plotChannels: PlotChannel[]` + `queriedRange: Range` + fetched `series`;
  the established rules — query first, commit plot state only on success;
  optimistic remove with rollback; **one plot operation at a time** (busy =
  disabled); polite live-region announcements; error callouts. Capture must
  ride these rules, not fight them.
- **Series query** (`internal/series/series.go`): accepts channel ids across
  runs, clamps buckets (default 1200, range 1..10000), validates inputs
  (unknown ids → invalid error), returns a dense grid with nulls for empty
  buckets. The capture flow **reuses this exact service** — one code path
  for live plots and frozen plots.
- **Channel catalog**: `redata_ts_channels` (uuid PK, FK to runs with
  cascade, unique per run+name) — the resolve-by-ids source for capture.
  There is no public resolve-by-id GraphQL query today (`runChannels(runId)`
  is the only metadata surface); this design needs one **store-level**
  function, not a new public API (see D2/D3).
- **Deep-link precedents**: `/run/:id` + the "Run not found" state pattern
  (unknown id → NonIdealState + action, never a blank page); Search's `?q=`
  entry-hint parameter. Goose migrations embedded in the binary
  (`00001`, `00002`); Postgres convention: varchar(255) names, timestamptz,
  "only metadata is stored here" (the sample data lives in Iceberg — this
  design deliberately adds a bounded exception, D2).
- **GraphQL conventions**: schema-first gqlgen; input objects for complex
  mutations; unknown-id queries return `null` (UI shows not-found); codegen
  on the frontend (`bun run codegen`), `yarn sync-schema` for the docs site.
- **Known adjacent wart** (fix in this slice): `reloadAtRange` sets
  `queriedRange` *before* the re-query and has no rollback — a failed zoom
  re-query leaves the caption showing the new range over stale data.
  Capture's what-you-see-is-what-you-freeze contract requires a consistent
  (channels, range, series) triple, so the range commit moves into the
  success path (same `onCommit`/`onFailure` pattern add/remove already use).

## Prior art

- **Grafana dashboard snapshots** (verified against grafana/grafana source,
  issues #2139/#19831, and Grafana Cloud docs, 2026-12-06): a snapshot is
  "a dashboard json model with the metric data contained within it" stored
  server-side, addressed by a short key at `/dashboard/snapshot/<key>`;
  optional name at publish; optional expiration; unknown/expired keys 404.
  - **Adopt:** server-side frozen payload; short key; optional name;
    not-found state.
  - **Reject — expiration:** review documents cite snapshots for years
    ("links don't go stale years down the line"); v1 snapshots never expire.
  - **Reject — client-supplied payload data:** Grafana's snapshot API stores
    whatever the browser posts ("Creating snapshot with data is not possible
    via api as the snapshot creation logic is done in the browser" —
    grafana maintainers; the API "just saves the result", a documented
    usability failure). reData's server resolves ids and re-queries the
    series itself at capture time — authoritative, tampon-sized input, and
    the freeze is guaranteed self-consistent (D3).
- **In-repo:** the run-not-found pattern, `?q=` entry hints, the series
  service, and the commit-on-success plot rules are all reused rather than
  reinvented. Nothing in the codebase anticipates snapshots (the inert
  `RunTag`/`Blob` schema placeholders are unrelated and stay untouched).

## Options considered / design decisions

### D1: Sharing mechanism — server-side snapshot (chosen; directed)

Direct URL encoding (the original REQ text) was rejected in the scope round:
URLs grow with every channel (36-char UUIDs each), and a live-encoding URL
keeps "reproducing" whatever the data says *now* — the citation drifts. A
server-side snapshot inverts it: the URL is a short, stable *reference*;
everything else is frozen at capture. Directed by Mark 2026-12-06.

### D2: Payload fidelity — frozen payload (recommended; PDR decision)

The fidelity requirement ("look the same as when the user took the snapshot")
has three achievable levels:

| Level | Stored | Survives rename | Survives run/channel deletion | Survives later re-ingest |
| ----- | ------ | --------------- | ----------------------------- | ------------------------ |
| A — pointer | channel ids + range | ✗ | ✗ (link breaks) | ✗ (plot shifts) |
| B — frozen metadata | resolved channel rows + range; series re-queried on open | ✓ | ✗ (series query fails) | ✗ (plot shifts) |
| C — frozen payload | metadata + range + buckets + **downsampled series** | ✓ | ✓ | ✓ |

**C is recommended** — it is the only level that satisfies both of Mark's
statements, and it makes the snapshot view a pure replay (no Trino query on
open: fast, and independent of the lakehouse being up). Cost, stated
plainly: **Postgres starts holding plot data** — a deliberate exception to
the "only metadata is stored here" convention, justified because a snapshot
is a review *record* (immutable citation), not telemetry: bounded size
(buckets ≤ 10000 clamp × ≤ 100 channels; typical capture 10 × 1200 ≈
a few hundred KB), written once, read by code, never updated. A also needs a
public resolve-by-id query; B and C don't (the series query takes ids
as-is) — so Mark's Q2 choice (resolve-by-id) lands as the **store-level**
function capture uses internally, and the public `channels(ids:)` GraphQL
query is not needed for v1. **PDR: confirm C** (and the Postgres exception);
B is the fallback if holding series data in Postgres is unacceptable — at
the price of snapshots breaking when their run is deleted.

### D3: Capture authority — server resolves + re-queries (chosen)

The mutation input is small and trusted: `channelIds` + `from`/`to` +
optional `buckets` + optional `name`. The server resolves the ids to frozen
channel rows (join runs for names; unknown ids → error naming them, mirroring
the series query's unknown-channel rejection), re-runs the series service at
the captured range/buckets, and stores that result. The client never sends
series data (Grafana's failure mode, prior art above). Semantics note: data
appended between the user's last render and the capture is *not* in the
snapshot — the capture is authoritative **at capture time**, which is the
property review documents want.

### D4: Snapshot view — pure artifact view (recommended; PDR decision)

The snapshot URL renders a dedicated view: provenance banner + frozen plot +
**Open in Explore** + **Copy link**. It is deliberately *not* the three-panel
Explore workspace: Mark's "no way to change the plot after it's been
snapshot" reads most safely as the cited artifact being immutable and
uneditable in place. **Open in Explore** hands the frozen channels + range to
a live session (react-router `location.state` — no URL encoding, no server
side effects); edits there are local and never write back. Alternative
considered: the Explore shell in a "snapshot mode" — rejected because local
edits would desync the address bar from the screen (the exact staleness
confusion this slice exists to remove) and imply editability the artifact
must not have.

### D5: Route — `/explore/snapshot/:code` (chosen)

Self-describing in shared documents (the URL itself says what it is), groups
the feature under its workspace, and matches the existing flat resource
routes (`/run/:runId`). Alternatives: top-level `/snapshot/:code` (shorter,
more ambiguous) and `/explore?code=` (query-param style; weaker as a durable
citation shape). Code charset is URL-safe by construction (D8).

### D6: RunInfo deep-link — `/explore?run=<runId>` auto-expand (recommended; PDR decision)

The link carries **one run uuid** as an entry hint: Explore auto-expands that
run in the tree (channels lazy-load as usual); **nothing is auto-plotted** —
a run can hold hundreds of channels, and plotting stays the deliberate
select-vs-add action (US-ts.plot). Refresh-safe, shareable, and consistent
with the snapshot-only model (the hint is entry state, not live-synced plot
state). Flagged for PDR: this puts a single run id in the URL — an entry
hint, not "plot state encoded in the URL"; confirm it does not conflict with
the no-direct-encoding direction. Rejected alternatives: pre-plot all of a
run's channels (unusable plots, violates the deliberate-plot philosophy);
`location.state`-only handoff (not refresh-safe, not shareable).

### D7: Capture UX — dialog with optional name (recommended; PDR decision)

Snapshots are immutable, so the **only chance to label one is at capture** —
and review documents benefit from a title ("Test 47 — thrust curve"). The
Snapshot button opens a small dialog (slice-1 dialog pattern): optional name
input (focus starts there; Enter captures; Esc cancels), a helper stating
immutability, Capture/Cancel. Alternative: one-click capture without a name
(simpler; labels never exist). The button is disabled unless the plot is
settled and non-empty (toolbar busy/disabled rules extend to capture).

### D8: Short code — random, unambiguous, collision-retried (chosen)

10 characters from a 32-char unambiguous lowercase-alphanumeric alphabet
(no `i l o 0 1`-style confusables), `varchar(16)` primary key, generated with
crypto/rand; on PK collision, regenerate and retry (bounded). ~2^50 space —
collisions are a non-event at review-document scale. **Unguessable ≠
secret:** with no auth at this stage (REQ-security.no-auth holds), a code is
a citation address, not an access control; the auth slice revisits if
snapshots ever need confidentiality.

### D9: Retention — none in v1 (chosen)

No expiration (review documents; prior art rejects it for this use), no
delete/rename mutation, no management UI — write-once, read-by-code. The
table has **no FK to runs/channels**, so deleting a run never cascades to
its snapshots (the deletion-resistance is the requirement). Operator-level
SQL remains the management path until a management slice exists.

### D10: Caps — 100 channels per snapshot; series clamps reused (chosen)

Capture is a new *durable* surface on an open server, so it gets a generous
bound: ≤ 100 channel ids per snapshot (the UI's chips are unusable well
before that), `from` < `to` required, non-empty ids, name ≤ 255 chars, and
buckets reuse the series service clamp (default 1200, 1..10000). Live
`series` queries are unchanged. Worst-case payload (100 × 10000) is large
(~10–20 MB jsonb) but bounded and toast-compressed; a points-budget cap is
available as a PDR-tunable if the worst case bothers anyone (typical captures
are ~10 × 1200 ≈ a few hundred KB).

## Proposed design

### Postgres schema (migration `00003_plot_snapshots.sql`)

```sql
-- +goose Up
-- Plot snapshots: immutable capture of a plot for shareable citations.
-- Deliberately NO foreign keys to runs/channels: a snapshot must outlive
-- its sources (that is the fidelity requirement). The frozen payload is
-- stored as JSONB — the schema's first JSONB column, justified because a
-- snapshot is a review record, not telemetry, and nothing queries inside
-- the payload.
CREATE TABLE redata_plot_snapshots (
    code        varchar(16) PRIMARY KEY,   -- short link code (D8)
    name        varchar(255),              -- optional label (immutable)
    created_at  timestamptz NOT NULL DEFAULT now(),
    range_from  timestamptz NOT NULL,
    range_to    timestamptz NOT NULL,
    buckets     integer NOT NULL,
    channels    jsonb NOT NULL,            -- frozen [{id,name,unit,sourceColumn,rowCount,tsMin,tsMax,runId,runName}]
    series      jsonb NOT NULL             -- frozen [{channelId,timestamps[],values[]}]
);
CREATE INDEX redata_plot_snapshots_created_idx ON redata_plot_snapshots (created_at DESC);
-- +goose Down
DROP TABLE IF EXISTS redata_plot_snapshots;
```

### GraphQL surface (REQ-api.graphql-snapshots detail)

```graphql
input PlotSnapshotInput {
  channelIds: [ID!]!   # the plotted channels, in plot order; ≤ 100
  from: String!        # RFC3339 UTC — the queried range
  to: String!
  buckets: Int         # optional; default 1200; clamped 1..10000 (series rules)
  name: String         # optional label; immutable after capture
}

# Frozen wire types — Series is NOT reused: Series.channel is RunChannel!
# whose run: Run! would fail to resolve for a deleted run, the exact case
# snapshots must survive.
type PlotSnapshotChannel {
  id: ID!
  name: String!
  unit: String
  sourceColumn: String!
  rowCount: Int64
  tsMin: String
  tsMax: String
  runId: ID!
  runName: String!
}

type PlotSnapshotSeries {
  channelId: ID!
  timestamps: [Float!]!   # Unix epoch seconds (Series convention)
  values: [Float]!        # null where a bucket holds no samples
}

type PlotSnapshot {
  code: String!
  name: String
  createdAt: String!
  from: String!
  to: String!
  buckets: Int!
  channels: [PlotSnapshotChannel!]!
  series: [PlotSnapshotSeries!]!
}

type Mutation {
  # Captures the plot: resolves ids, re-queries the series server-side,
  # freezes everything, returns the snapshot (code included).
  createPlotSnapshot(input: PlotSnapshotInput!): PlotSnapshot!
}

type Query {
  # The frozen payload by short code; null when unknown (run-not-found
  # convention → the view's not-found state).
  plotSnapshot(code: String!): PlotSnapshot
}
```

Error semantics: `createPlotSnapshot` returns a GraphQL error for unknown
channel ids (naming them, mirroring the series query), empty/oversized id
lists, `from >= to`, or backend failure — nothing is stored on error.
`plotSnapshot` returns `null` for an unknown code (not an error).

### Server flow (capture)

1. Resolver validates the input (caps, range, name length; buckets clamped
   by the series service).
2. Store: resolve channels by ids — one query joining `redata_ts_channels`
   + `redata_runs` for names; any missing id → invalid error naming it.
3. Series service: re-query at (resolved ids, from, to, buckets) — the same
   path the live plot uses (validation, clamps, dense-grid assembly).
4. Store: generate a code (D8) and INSERT the frozen payload; regenerate +
   retry (bounded, ~5 attempts) on PK collision.
5. Return the `PlotSnapshot`. Store-level function for step 2 is new
   (`GetTsChannelsByIDs`-shaped); no public resolve-by-id API is added.

### Frontend

- **Explore toolbar**: "Snapshot" button (Phosphor camera icon), enabled
  when `plotChannels.length > 0 && seriesStatus === 'ok'` (settled rule);
  opens the capture dialog (D7). On success: announce, then
  `navigate('/explore/snapshot/<code>')` (push — Back returns to the live
  session; live plot state is ephemeral by design under the snapshot-only
  model).
- **Snapshot dialog** (shadcn Dialog, slice-1 pattern): optional name input
  (focus first, Enter captures, Esc cancels), immutability helper, Capture
  button with busy state (controls disabled during the mutation), error
  callout inside the dialog.
- **Snapshot view** (`pages/SnapshotView.tsx`, route `explore/snapshot/:code`):
  one-shot imperative fetch of `plotSnapshot(code)`; renders Nav + provenance
  banner (Badge "Snapshot" · name · captured UTC · channel count · range) +
  read-only chips (labeled list) + `TimeseriesPlot` fed from the frozen
  payload (mapped to the existing `SeriesResult` shape — the plot component
  is reused as-is) + caption. Actions: **Open in Explore** (handoff via
  `location.state`: frozen channels + range seed a live session that
  re-queries live data — the live session is live by nature) and **Copy
  link** (async clipboard; non-secure-origin fallback shows the URL in a
  selectable read-only field; result announced politely). Unknown code →
  "Snapshot not found" NonIdealState + "Open Explore" (run-not-found
  pattern). Backend error → alert callout.
- **Explore `?run=` handling**: read the search param once per mount; when
  it matches a loaded run, auto-expand it (existing lazy-fetch path);
  unknown id → ignore silently. Nothing is plotted from it.
- **Explore `location.state` handoff**: when present, seed
  `plotChannels`/`queriedRange` from it and run the normal load-and-commit
  path (the frozen payload carries every `PlotChannel` field, including
  tsMin/tsMax for range math).
- **Related fix**: `reloadAtRange` moves its `queriedRange` commit into the
  success path (rollback on failure), so the committed
  (channels, range, series) triple is always consistent — capture's
  what-you-see-is-what-you-freeze contract depends on it.
- Codegen (`bun run codegen`) picks up the new operations; `yarn sync-schema`
  refreshes the docs-site schema page.

### Error handling summary

| Path | Behavior |
| ---- | -------- |
| Capture: unknown channel id | GraphQL error naming the ids; dialog callout; nothing stored; plot + URL unchanged |
| Capture: validation (empty/oversized ids, range, name) | same — in-dialog callout |
| Capture: series/Trino failure | GraphQL error; nothing stored; retry available |
| Open: unknown/malformed code | `null` → "Snapshot not found" state + Open Explore |
| Open: backend failure | alert callout on the view |
| `?run=` unknown id | ignored; Explore loads normally |
| Handoff refresh | `location.state` lost → plain Explore (accepted; the snapshot URL remains the durable artifact) |

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| REQ-db.migration-snapshots | exposes | migration `00003`: `redata_plot_snapshots` (DDL above; no FKs by design) | proposed |
| REQ-api.graphql-snapshots | exposes | `createPlotSnapshot(input)` / `plotSnapshot(code)` + `PlotSnapshotInput`, `PlotSnapshot`, `PlotSnapshotChannel`, `PlotSnapshotSeries` (schema above) | proposed |
| store: resolve channels by ids | internal | `GetTsChannelsByIDs(ids)` → rows + run names; missing ids reported | proposed |
| frontend route `/explore/snapshot/:code` | exposes | snapshot view (found / not-found / error) | proposed |
| frontend entry hint `/explore?run=:id` | exposes | auto-expand entry hint (D6) | proposed |

## Data flow

Capture:

```d2
direction: right

engineer: Test engineer
live: "Live Explore (/explore)"
dialog: "Snapshot dialog (optional name)"
mutation: "Mutation createPlotSnapshot"
resolve: "Store: resolve channel ids (+ run names)"
seriesSvc: "Series service (clamp 1..10000, dense grid)"
trino: "Trino / Iceberg"
table: "redata_plot_snapshots (Postgres jsonb, short-code PK)"
errCap: "Error: unknown id / cap / validation — dialog callout, nothing captured"

engineer -> live: "plots channels; zoom / re-query"
live -> dialog: "Snapshot (enabled when settled + non-empty)"
dialog -> mutation: "channelIds + from/to + buckets? + name?"
mutation -> resolve: "validate (non-empty, ≤100 ids, from<to)"
resolve -> errCap: "any id missing"
resolve -> mutation: "frozen channel rows + run names"
mutation -> seriesSvc: "re-query at captured range/buckets (server-authoritative)"
seriesSvc -> trino: "bucketed query"
mutation -> table: "INSERT frozen payload (code; collision → regenerate, retry)"
table -> live: "PlotSnapshot{code} → navigate to snapshot view"
```

Replay:

```d2
direction: right

reviewer: "Reviewer (any browser, years later)"
route: "/explore/snapshot/:code"
view: "Snapshot view (frozen render — no series query)"
query: "Query plotSnapshot(code)"
table: "redata_plot_snapshots"
notfound: "Snapshot not found state"
exploreLive: "Live Explore session (Open in Explore handoff)"

reviewer -> route: "opens the shared link"
route -> view: "mount"
view -> query: "plotSnapshot(code)"
query -> table: "lookup by code"
table -> view: "frozen channels + series — renders exactly as captured"
table -> notfound: "unknown code → null"
view -> exploreLive: "Open in Explore (location.state: channels + range; live re-query, never writes back)"
```

### Flow description

1. **Capture:** the engineer's settled plot (channels + queried range +
   buckets) → dialog → mutation → server validates, resolves ids (missing ids
   abort with nothing stored), re-queries the series service, and INSERTs the
   frozen payload under a fresh short code → the app navigates to the
   snapshot view; the address bar is now the shareable link.
2. **Replay:** any browser opens the code → `plotSnapshot(code)` → the frozen
   payload renders directly (no Trino query): identical channels, range, and
   data as at capture, surviving renames, deletions, and re-ingests. Unknown
   codes hit the not-found state, never a blank page.
3. **Continue working:** Open in Explore hands the frozen channels + range to
   a live session via router state (no URL encoding); the live session
   re-queries current data and never writes back to the snapshot.
4. **Error/edge paths:** every capture failure is an in-dialog callout with
   nothing stored (retry is safe — a failed capture creates no row); the
   `?run=` hint ignores unknown runs; a handoff refresh degrades to a plain
   Explore session.

## Spikes and unknowns

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| Payload size in Postgres | no (analysis) | bounded by the series clamps: typical 10 × 1200 ≈ few hundred KB; worst case 100 × 10000 ≈ 10–20 MB jsonb (toast-compressed, write-once) | D10 caps; optional points-budget cap left as a PDR-tunable |
| Code collisions | no (analysis) | 32^10 ≈ 2^50 space; retry on PK insert | D8; collision-retry test planned |
| First JSONB column in the schema | no | Postgres-native; nothing queries inside the payload; validates on write | D2 — flagged as the convention exception PDR approves |
| Frozen render fidelity | no | `TimeseriesPlot` consumes `{channels, series}` — the frozen payload maps 1:1 onto `SeriesResult`; no plot-component changes | replay is a pure render; e2e asserts wire-level equality |
| Handoff via `location.state` | no | survives SPA navigation, lost on refresh/direct link | accepted (D4); the snapshot URL stays the durable artifact |

No spike is needed: every mechanism (series service, clamps, dialog pattern,
not-found pattern, goose migrations, dygraphs rendering) already exists and
is tested in slices 1–2.

## Test strategy (see `docs/test-plan.md`)

- **Go unit/integration:** store snapshot lifecycle incl. **deletion-
  resistance** (delete the run → snapshot still retrievable and complete) and
  collision retry; resolver validation paths (unknown ids named in the error,
  caps, clamp, range); handler-over-GraphQL create/get; migration 00003
  applies under the store integration-test convention.
- **Live e2e (smoke_timeseries.py extension):** create → get → payload
  equality; delete run → still retrievable.
- **Frontend e2e (Playwright):** the round-trip — plot fixture channels →
  Snapshot → assert the URL, then open the snapshot URL in a fresh context
  and assert chips/caption/banner **plus wire-level equality** of the frozen
  series against the original `series` response; not-found state; `?run=`
  auto-expand (and unknown-id ignore); dialog keyboard path (focus, Enter,
  Esc); axe scans of the snapshot view (found + not-found).
- **Vitest:** dialog behavior, snapshot-view states, `?run=` parse/expand-
  once effect, handoff seeding, and the `reloadAtRange` rollback fix.
- **Docs contract:** `yarn sync-schema` after the schema delta; a docs-site
  page only when the feature is implemented and verified (REQ-docs.contract).

Passing means: the traceability rows for REQ-ts.plot-link,
REQ-ts.explore-deeplink, REQ-db.migration-snapshots, and
REQ-api.graphql-snapshots all go green on dev + production paths, with the
round-trip fidelity assertion as the centerpiece.

## Implementation deviations

None. (Filled in during Phase 4.)

## Requirements traceability (see `docs/test-plan.md`)

The matrix rows for this feature (planned) live in `docs/test-plan.md` —
functional: REQ-ts.plot-link, REQ-ts.explore-deeplink; interface:
REQ-db.migration-snapshots, REQ-api.graphql-snapshots.

## Reviews (see `pdr.md` / `cdr.md` in this folder)

| Review | Record   | Date | Outcome |
| ------ | -------- | ---- | ------- |
| PDR    | `pdr.md` |      | pending — presented 2026-12-06 |
| CDR    | `cdr.md` |      |         |
