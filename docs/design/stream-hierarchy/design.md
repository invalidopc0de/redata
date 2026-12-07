# Stream Hierarchy & Additive Channel Evolution (stream-hierarchy) — Design Proposal

Status: Draft (for PDR)
Author: OpenCode agent (with Mark Saunders)
Date: 2026-12-07

> Implements **REQ-stream.model** (recorded 2026-12-06, "direction — no slice
> scheduled"; this slice schedules it) plus the **additive channel evolution**
> it requires (the D5 follow-up from `python-client`). Respects the
> **REQ-stream.time-domains** compat constraint (do not design out multiple
> timestamps). Builds on the just-shipped dedup `stream_id` label
> (REQ-ts.message-dedup) and the D16 reserved-column ALTER mechanism.

## Problem

A flight or test vehicle produces telemetry from many **logical data streams**
— a flight computer's IMU data, its GPS, motor control, health — each a group
of channels sharing one sample timestamp, each possibly ingested through
redundant sources (umbilical + RF). Today reData models a run's channels as a
**flat space**: one Iceberg table per run, channels unique by `(run_id, name)`,
and — because `checkSchemaMatch` demands an identical channel set per upload —
**all channels must arrive in the first file's schema**. So a vehicle's 50
streams cannot share one run: the second stream's channels fail the job with
`SchemaMismatch` ("a run's schema is fixed by its first upload", design D5 of
`python-client`). The `python-client` slice worked around this with one run per
stream (the benchmark's 50 runs), which is not what a vehicle looks like.

Mark's directive (2026-12-07): *"all of these streams should exist in the same
run … the UI should show the run as the top level element, with streams
underneath it, then channels under that"* and *"having multiple disjoint
streams per run is very important."* This slice makes that the model: **one
run, many disjoint streams, channels grouped under their stream**, with the
run table growing additively as each stream's data arrives, and the UI tree
becoming **run → stream → channel**.

Why now: the dedup `stream_id` label and the D16 ALTER mechanism both landed
in `python-client` (CDR 2026-12-07) — the two building blocks this slice needs
are already proven and in the tree. REQ-stream.model was recorded as direction
a day earlier; this is the slice that realizes it.

## Requirements (see `docs/user-stories.md` and `docs/requirements.md`)

| Story / requirement IDs implemented | Notes |
| ------------------------------------ | ----- |
| REQ-stream.model | The slice's requirement: runs → streams → channels; a channel belongs to exactly one stream; a stream may be ingested via multiple sources. Status flips proposed → implemented at this slice's CDR. |
| REQ-stream.time-domains | **Compat constraint only** — this slice must not design out multiple timestamps per sample. It builds the stream hierarchy on the single `ts` (sample) domain and leaves evolution room for more; it does not implement time domains (that + REQ-ts.plot-axis remain future). |
| REQ-ts.message-dedup | Built upon, not changed: the per-row `stream_id` label becomes the first-class stream's identity. The dedup load path is unchanged; stream assignment rides alongside it. |
| REQ-ts.table-per-run | Interacts (seam #2): one Iceberg table per run stays; evolution grows its columns; the `(run_id, name)` channel-uniqueness rule stays (D3). |
| REQ-ts.derived-channel | Future, cross-noted: streams are calculated-channels' sample-alignment foundation; designed together later, not here. |

New story added in `docs/user-stories.md`: **US-stream.hierarchy** (browse a
vehicle's telemetry by stream). Out-of-scope items live in
`docs/requirements.md`.

## Existing context

- **Postgres metadata** (migrations `00001`–`00005`): `redata_runs`,
  `redata_run_properties`, `redata_systems`, `redata_ts_channels`
  (`channel_id` PK, `run_id` FK cascade, `name`, `unit`, `source_column`,
  `iceberg_column`, `row_count`, `ts_min`, `ts_max`, **`UNIQUE (run_id, name)`**),
  `redata_ts_ingests` (`chunk_id` UNIQUE, `session_id` uuid — a transport
  grouping tag, no FK), `redata_plot_snapshots`. The server owns the schema;
  goose migrations apply at startup.
- **Iceberg lakehouse**: one table per run (`RunTableName(run_id)`), flat
  columns, format v2, Trino 484. The reserved `msg_id`/`stream_id` string
  columns ride on rows (dedup label); `stream_id` is **per-row**, not a catalog
  entity.
- **Ingest pipeline** (`internal/ingest`): async job → discover schema →
  `checkSchemaMatch` (two-way exact match, reserved columns excepted) → stage →
  MERGE/INSERT load. `adoptReservedColumns` (D16) already does
  `ALTER TABLE ADD COLUMN` per missing reserved column — **spike-verified on
  Trino 484 / Iceberg v2** — the mechanism additive evolution generalizes.
  Per-run serialization (D14): one job at a time per run.
- **GraphQL**: `Run`, `RunChannel`, `IngestJob` types; `runChannels(runId:)`,
  `series(input:)`. `RunChannel.run` is now populated (S-1). No stream type.
- **Frontend** (`redata-frontend`): `ChannelTree` is **run → channels** (two
  levels, WAI-ARIA tree pattern, lazy-load, keyboard model). Explore plots
  selected channels.
- **Client** (`clients/python`, `redata`): `session(run, stream=...)` already
  binds one session to one stream label (stamped as `stream_id`); `session_id`
  groups a session's flushes. This is the "proto-stream" seam #4 names.
- **Recorded seams** (`timeseries-ingest` → "Future direction"): (1) single
  time axis → time domains; (2) wide file = implicit aligned group → explicit
  streams, and the table-per-run name-reuse interaction; (3) plot-axis UX;
  (4) client `session_id` as proto-stream to subsume; (5) calculated channels.
  This slice evolves seams 2 and 4; respects 1, 3, 5 as future.

## Prior art

- **D16 reserved-column adoption** (`adoptReservedColumns`) — **reuse/generalize**:
  the per-column `ALTER TABLE ADD COLUMN` mechanism, already spike-verified,
  becomes the engine of additive channel evolution.
- **The dedup `stream_id` label** (REQ-ts.message-dedup, shipped) — **reuse as
  identity**: the first-class stream's `label` *is* the per-row `stream_id`
  value, so hierarchy and dedup key are one concept (not a parallel one).
- **Client `session(run, stream=...)`** (shipped) — **reuse as the stream
  binder**: a session already carries one stream label; subsume rather than add
  (seam #4).
- **Hierarchical naming** (e.g. `device.stream.channel` dotted names) —
  **reject as the mechanism**: names sanitize to `[a-z0-9_]` (dots collapse),
  and a name-prefix hierarchy is fragile and unenforced. Streams become real
  entities; the tree groups by FK, not by parsing names. (Stream-*qualified*
  channel names remain a guidance convention for same-named channels across
  streams — D3.)
- **Per-stream Iceberg tables** — **reject**: violates REQ-ts.table-per-run
  (one table per run) and the plot/query model; evolution grows the one table.

## Options considered

The four forks were put to Mark (2026-12-07); he approved the leans. Recorded
here with the chosen option first.

### Fork A — Stream entity model

- **Option A1: First-class stream entity backing the `stream_id` label (CHOSEN).**
  A `redata_streams` table (per run); a channel's `stream_id` FK; the stream's
  `label` *is* the dedup `stream_id` value. One concept for hierarchy + dedup +
  "channel belongs to one stream."
  - Pros: real, queryable hierarchy; enforces "channel ∈ exactly one stream";
    unifies with the shipped dedup label; the tree groups by FK.
  - Cons: a migration + backfill; stream identity vs. the run-scoped dedup
    scope needs care (D1).
- **Option A2: A stream-label attribute on channels (no separate table).**
  - Pros: lighter (one column). Cons: no stream-level object to hang the tree
    node, metadata, or future per-stream behavior on; "channel ∈ one stream"
    is a bare string, not a relationship; duplicates the label per channel.
- **Option A3: Generalize `session_id` into the stream concept.**
  - Pros: reuses the client seam. Cons: `session_id` is a transport grouping
    (one stream may have many sessions/sources); conflating transport and
    logical stream is the parallel-concept mistake seam #4 warns against.
    (Session subsumption is handled at the client layer instead — D8.)

### Fork B — Additive evolution semantics

- **Option B1: Generalize D16's ALTER mechanism; relax `checkSchemaMatch` to
  allow extra table columns; type-drift still fails loud; evolve serialized
  per run (CHOSEN).**
  - Pros: reuses the proven mechanism; disjoint streams converge in one table;
    per-channel `row_count` stays correct (only the file's channels upsert);
    serialization (D14) already prevents concurrent-ALTER races.
  - Cons: the table widens (1000 columns) — fine for Iceberg/Parquet, and the
    benchmark will verify it; "extra columns allowed" weakens the old exact
    match, so the type-drift guard must stay sharp.
- **Option B2: Keep exact match; require a pre-declared full schema.**
  - Rejected: pushes the whole vehicle's schema into one first file — exactly
    the rigidity Mark's directive removes; streams couldn't arrive independently.
- **Option B3: Per-stream staging tables merged into the run table.**
  - Rejected: a parallel storage concept, extra Trino surface, and it fights
    table-per-run; evolution of the one table is simpler.

### Fork C — Client sessions

- **Option C1: Subsume — a session is a stream's uploader instance; the stream
  label is the logical stream, `session_id` the transport grouping; no parallel
  concept (CHOSEN, seam #4).**
  - Pros: honors the recorded seam; the client API (`session(run, stream=...)`)
    already expresses it; redundancy (many sources/sessions per stream) falls
    out naturally.
  - Cons: none material — this is the conceptual alignment the seam asked for.
- **Option C2: Parallel "stream uploader" object alongside sessions.**
  - Rejected: the exact parallel concept seam #4 says to avoid.

### Fork D — Slice shape

- **Option D1: One slice, server-first halves (CHOSEN, the python-client
  pattern).** Half 1: migration + evolution + stream model + GraphQL, verified
  live (the vehicle shape: 50 disjoint streams in one run). Half 2: frontend
  tree + client polish + e2e.
  - Pros: the risky server half lands and verifies before the UI builds on it;
    per-commit review cadence; the benchmark becomes the half-1 acceptance test.
  - Cons: one slice touches server + frontend (but the halves are sequential
    and independently reviewable).
- **Option D2: Two slices (server evolution; then hierarchy + UI).**
  - Rejected as unnecessary splitting: the model and the UI tree are one user-
    visible feature; evolution without the hierarchy still can't show the
    vehicle shape. (If the frontend half proves large, it can split at
    implementation — a commit-boundary decision, not a slice decision.)

## Proposed design

Decisions D1–D10. (Naming: "stream" = the logical data stream of
REQ-stream.model; its `label` is the `<device>.<stream>` dedup string.)

### D1 — Stream is a first-class, per-run entity whose label is the dedup `stream_id`

A new table:

```sql
CREATE TABLE redata_streams (
    stream_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id     uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    label      varchar(255) NOT NULL,   -- the dedup stream_id value; '' = the implicit run-wide stream
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, label)
);
```

- A stream is **per run** (a run's IMU-data stream); its **label** carries the
  system-level identity the dedup design established (the same label across
  runs of a system denotes the same logical stream — identity for phase-3
  correlation, *not* enforced, per "labels are opaque to the server"). Dedup
  scope stays per run table (unchanged).
- `label = ''` is the **implicit run-wide stream** — where plain uploads (no
  `stream_id` column) and their channels land, matching the dedup design's
  `''` convention. Every run therefore has (or gets on first ingest) an
  implicit stream.
- `UNIQUE (run_id, label)`: a run's stream labels are distinct.

### D2 — A channel belongs to exactly one stream, assigned at ingest from its label

`redata_ts_channels` gains `stream_id uuid REFERENCES redata_streams(stream_id)`
(**NOT NULL** after the D5 backfill). Assignment at ingest:

- A file whose rows carry a `stream_id` label resolves/creates the run's stream
  `(run_id, label)` and assigns the file's channels to it. The label is the
  same string stamped on the rows (dedup) — one concept.
- A **plain file** (no `stream_id` column) → the run's **implicit stream**
  (`''`).
- **Mixed labels within one file** (rows carrying two distinct non-null
  `stream_id`s) are a contract violation → the job **fails loud** with a verbatim
  error (the fail-loud stance of D13 in `python-client`); a chunk is one
  stream's aligned group (seam #2: one packet = one stream sample).
- Resolution is **implicit** (the stream appears on first ingest of its label) —
  no pre-registration, consistent with "labels are opaque." (An explicit
  stream-registration API is a possible future addition, not this slice.)

### D3 — Channel names stay unique per run; the hierarchy is metadata, not names

`UNIQUE (run_id, name)` is **unchanged**: the run's Iceberg table has flat
column names, so two channels in one run cannot share a name. The stream
hierarchy is the channel's `stream_id` **FK**, not name qualification. The tree
groups channels under their stream regardless of name.

- Guidance (not enforced): when two streams in one run need same-named
  channels, use **stream-qualified names** (`engine1_thrust`, `engine2_thrust`)
  — the flat-column model requires run-unique names, and qualification keeps
  them distinct while reading naturally. (This is convention; the server stores
  names opaquely.)

### D4 — Additive channel evolution (generalize D16)

Relax `checkSchemaMatch` and add an evolution step, reusing the
`adoptReservedColumns` `ALTER TABLE ADD COLUMN` mechanism:

- **New channels** (in the file, not in the run table) → `ALTER TABLE … ADD
  COLUMN` each (Iceberg v2 / Trino 484, already spike-verified for reserved
  columns). The reserved `msg_id`/`stream_id` adoption becomes a special case
  of the same path.
- **Shared channels** must keep compatible types — **type drift still fails
  loud** with `SchemaMismatch` (verbatim), exactly as today. Evolution is
  additive, never a retype.
- **Extra table columns** (channels from *other* streams) are now **allowed**:
  the file simply doesn't provide them; its rows carry null there. This is the
  relaxation that lets disjoint streams share a run. (The old "table has column
  the file does not provide → mismatch" error is removed for non-reserved
  columns.)
- Evolution runs **serialized per run** (D14: one job at a time per run), so no
  concurrent-ALTER race; the MERGE/pre-check path is unchanged downstream
  (it maps by column name).
- The run table widens (e.g. 1000 columns). Iceberg/Parquet handle this; the
  benchmark (50 streams × 20 channels, one run) is the acceptance proof.

### D5 — Migration `00006`: streams table + backfill

- Create `redata_streams` (D1).
- For every existing run **with channels**, create its implicit stream
  (`label = ''`); backfill those channels' `stream_id`.
- Add `redata_ts_channels.stream_id` **NOT NULL** (after backfill) + an index
  `(run_id, stream_id)` for the tree's grouped load.
- Existing runs' historical channels land in the implicit stream (they predate
  stream labels); new ingests assign streams from labels (D2). (A run's
  channels are never re-hived across streams — the hierarchy grows from the
  first stream-labeled upload forward.)

### D6 — GraphQL surface

```graphql
type Stream {
  id: ID!
  run: Run!            # populated (the S-1 convention)
  label: String!       # the dedup stream_id value; "" = implicit run-wide stream
  channelCount: Int!
  createdAt: String!
}

type Run {
  ...
  streams: [Stream!]!   # the run's streams, implicit stream first when present
}

type RunChannel {
  ...
  stream: Stream!       # the channel's stream (populated; NOT NULL after backfill)
}
```

- `runChannels(runId:)` is unchanged in shape; channels now carry `stream`.
  A `runStreams(runId:)` query (or `Run.streams`) feeds the tree's second
  level; the tree lazy-loads channels per expanded stream (as it does per run
  today).
- The dedup `stream_id` label and `Stream.label` are the same string — a client
  reading either sees one concept.

### D7 — Frontend tree: run → stream → channel

`ChannelTree` grows a **stream level** between run and channel (three levels,
same WAI-ARIA tree pattern, roving tabindex, lazy-load on expand):

- Expand a run → its streams (implicit stream labeled, say, *"run-wide"* or by
  its `''`→display convention); expand a stream → its channels.
- Selection/plumbing to Explore is unchanged (channels are still channels);
  the stream level is a grouping node (not selectable as a plot series).
- The tree's existing filter/keyboard model extends to the new level.

### D8 — Client: subsume, don't parallel (seam #4)

The client's `session(run, stream=...)` **is** the stream binder: one session
uploads one stream; its `stream` label is the `Stream.label`; `session_id`
stays a transport grouping tag (a stream may have many sessions/sources — the
redundancy story). No new client concept. Optional polish (half 2): expose
`stream` on the client's `RunChannel` model and a `run.streams()` helper; the
upload path is unchanged (the label is already stamped as `stream_id`).

### D9 — Time-domains compat constraint (REQ-stream.time-domains)

This slice builds the hierarchy on the **single `ts`** (the sample/primary
domain) and **must not design out multiple timestamps**:

- Evolution (D4) is the seam: a future file *could* carry additional typed
  timestamp columns (e.g. a ground-record domain) as added columns, and the
  series query grows an axis parameter (default: sample/primary) — without a
  schema rework. The stream model is domain-agnostic (a stream groups channels;
  it doesn't assume one time column beyond the run table's `ts`).
- This slice does **not** implement time domains or REQ-ts.plot-axis; it leaves
  them unblocked. Recorded so the constraint is visibly honored, not forgotten.

### D10 — Slice shape: one slice, server-first halves (Fork D1)

- **Half 1 (server):** migration `00006`; evolution (D4); stream resolution +
  assignment (D2); GraphQL surface (D6). Verified live on the dev stack with
  the **vehicle shape**: 50 disjoint streams × 20 channels in **one** run, each
  stream's channels queryable, per-stream dedup intact, type-drift still loud.
  The benchmark `stress_test.py` evolves from one-run-per-stream to
  one-run-50-streams as the acceptance test.
- **Half 2 (frontend + client):** `ChannelTree` run → stream → channel (D7);
  client `stream` polish (D8); integration + Playwright e2e (tree, lazy-load,
  keyboard/ARIA, axe).

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| `redata_streams` table | exposes (internal) | `stream_id` PK, `run_id` FK cascade, `label` (dedup `stream_id`; `''` implicit), timestamps, `UNIQUE (run_id, label)` | proposed |
| `redata_ts_channels.stream_id` | exposes (internal) | FK → `redata_streams`, NOT NULL post-backfill, indexed `(run_id, stream_id)` | proposed |
| Additive evolution | exposes (server) | new channels `ALTER ADD COLUMN`; shared columns type-checked (drift → `SchemaMismatch`); extra table columns allowed; serialized per run | proposed |
| `Stream` GraphQL type + `Run.streams` + `RunChannel.stream` | exposes | D6; `stream_id` label = `Stream.label` | proposed |
| Channel-tree level | exposes (frontend) | run → stream → channel, lazy, ARIA tree | proposed |
| Per-row `stream_id` dedup label | depends | unchanged (REQ-ts.message-dedup); now equals `Stream.label` | final (shipped) |
| Run Iceberg table (flat, per run) | depends | unchanged shape; widens via evolution | final |
| Client `session(run, stream=...)` | depends | subsumed as the stream binder; no API break | final (shipped) |

## Data flow

![Stream hierarchy data flow](dataflow.svg)

<details>
<summary>d2 source — canonical; regenerate the SVG with `d2` (v0.10.1)</summary>

```d2
direction: right

up: "Uploader (session / file / DataFrame)\nstream label stamped as stream_id"
job: "Ingest job (per-run serialized, D14)"
disc: "Discover file schema\n(ts + channels + optional msg_id/stream_id)"
res: "Resolve/create stream\n(run_id, label) — '' = implicit"
evol: "Evolve run table\nALTER ADD COLUMN per new channel\n(type drift -> SchemaMismatch)"
merge: "MERGE / INSERT load\n(dedup on (stream_id, msg_id))"
lake: "Iceberg run table (flat, widening)"
cat: "Catalog: channels -> stream_id FK\nstreams per run"
gql: "GraphQL: Run.streams / RunChannel.stream"
tree: "UI tree: run -> stream -> channel"
err: "Fail loud: type drift, mixed labels, contract violations"

up -> job
job -> disc
disc -> res: stream label (or implicit '')
res -> evol: new channels
evol -> merge
merge -> lake
evol -> err: type drift
disc -> err: mixed stream labels in one file
merge -> cat: upsert channels + row_count (only the file's channels)
cat -> gql
gql -> tree
```

</details>

### Flow description

1. **Upload** (session flush / file / DataFrame) → an ingest job, serialized
   per run (D14).
2. **Discover** the file schema (time column, value channels, optional
   `msg_id`/`stream_id`).
3. **Resolve the stream**: the file's `stream_id` label (or `''` for a plain
   file) resolves/creates the run's `(run_id, label)` stream; **mixed labels in
   one file fail loud**.
4. **Evolve the run table**: channels the table lacks are `ALTER ADD COLUMN`ed
   (D16 mechanism); shared channels are type-checked — **drift fails loud**
   (`SchemaMismatch`); extra columns from other streams are allowed.
5. **Load**: MERGE (dedup on `(stream_id, msg_id)`, unchanged) or plain INSERT;
   upsert the file's channels (each assigned its `stream_id`) + `row_count`/
   `ts_min`/`ts_max` — **only the file's channels**, so per-channel counts stay
   correct.
6. **Catalog → GraphQL → UI**: channels carry their stream; `Run.streams` and
   `RunChannel.stream` feed the tree's run → stream → channel levels.
- **Error/edge paths**: type drift → `SchemaMismatch` (verbatim); mixed stream
  labels → job fails loud; plain files → implicit stream; a stream with no
  channels yet → not listed.

## Spikes and unknowns

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| `ALTER TABLE ADD COLUMN` on a populated Iceberg v2 table (Trino 484) | **yes** (D16 reserved-column adoption, spike-verified 2026-12-07) | ADD COLUMN works on live tables; the reserved-column path uses it in production now | D4 generalizes the proven mechanism; low risk |
| A run table widening to ~1000 columns (MERGE + Parquet + Trino query) | **partial** (the benchmark ran 1000 channels — but across 50 tables, not one) | flat-column Iceberg handles wide tables; the open question is one *table* at 1000 columns | **Half-1 acceptance spike**: evolve one run table to 1000 columns via 50 disjoint-stream uploads and verify MERGE + series — the benchmark, reshaped |
| Channel-name uniqueness vs. per-stream channels (D3) | analysis | flat Iceberg columns force run-unique names; `(run_id, name)` stays | D3: hierarchy is metadata; stream-qualified names are guidance |
| Stream identity vs. per-run dedup scope (D1) | analysis (dedup design) | label = system-level identity, dedup scope = per run table | D1 keeps them distinct (label vs. scope), as the dedup design established |
| Backfill of historical channels (D5) | analysis | historical channels predate labels → implicit stream | D5 backfills to `''`; no re-hiving |

The one genuine unknown — **one run table widened to 1000 columns** — is the
half-1 acceptance spike (the reshaped benchmark), de-risked by the existing
1000-channel benchmark and the proven ALTER mechanism.

## Test strategy (see `docs/test-plan.md`)

- **Go unit**: evolution (new channels ALTER; type drift → `SchemaMismatch`;
  extra table columns allowed; reserved-column adoption still works); stream
  resolution (label → entity; implicit `''` for plain; **mixed labels fail
  loud**); migration backfill.
- **Store integration** (`REDATA_TEST_POSTGRES_URL`, postgres:14): `redata_streams`
  CRUD + `UNIQUE (run_id, label)`; channel `stream_id` FK + cascade +
  `(run_id, stream_id)` index; backfill of pre-existing channels to the
  implicit stream.
- **Client integration** (env-gated, the half-1 acceptance): **the vehicle
  shape** — 50 disjoint streams × 20 channels in **one** run; each stream's
  channels queryable and grouped; per-stream dedup intact (redundant upload of
  one stream dedups, others unaffected); the benchmark `stress_test.py`
  reshaped to one-run-50-streams and PASSing.
- **Frontend e2e** (half 2): tree run → stream → channel (lazy-load, expand/
  collapse, keyboard/ARIA, axe AA); selecting a stream's channels still plots.
- **Release-time benchmark**: the reshaped one-run vehicle shape becomes the
  release-time scale check (test-plan automation policy).
- Highest-risk path: **one run table at 1000 columns** (the half-1 spike).
  "Passing" = the two REQ rows' matrix checks green on the committed tree +
  the vehicle-shape integration live.

## Slice shape

One slice, server-first halves (D10 / Fork D1). Half 1 (server: migration,
evolution, stream model, GraphQL) lands and verifies live with the reshaped
benchmark; half 2 (frontend tree + client polish + e2e) builds on it. Per-commit
code review throughout; the register opens at the first half-1 commit.

## Implementation deviations

<!-- Filled in during/after Phase 4. -->

_None yet — implementation has not started._

## Requirements traceability (see `docs/test-plan.md`)

The matrix mapping REQ-stream.model (+ the compat constraint and the built-upon
REQ-ts.message-dedup / REQ-ts.table-per-run) to verifying checks is maintained
in `docs/test-plan.md`; it is the required CDR artifact and is not copied here.
(The matrix rows for this slice are added at implementation, per the
slice's test-plan update.)

## Reviews (see `pdr.md` / `cdr.md` in this folder)

| Review | Record   | Date | Outcome |
| ------ | -------- | ---- | ------- |
| PDR    | `pdr.md` |      |         |
| CDR    | `cdr.md` |      |         |
