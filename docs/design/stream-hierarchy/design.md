# Stream Hierarchy & Additive Channel Evolution (stream-hierarchy) — Design Proposal

Status: implemented — CDR passed 2026-12-08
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
becoming the **run → stream → channel** hierarchy, expanded as the full
qualified path (D7).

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
| REQ-ts.table-per-run | Interacts (seam #2): one Iceberg table per run stays; evolution grows its columns; the channel-uniqueness rule becomes `(run_id, qualified_name)` (D3). |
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
- **Hierarchical dotted naming** (`device.stream.channel`, e.g.
  `fc1.gps1.altitude`) — **adopt as the channel's identity, generalized**
  (Mark, PDR): the qualified name is a **generic dotted path** (arbitrary
  depth; channels nest within a stream, stream labels may nest), unique per
  run. What the design does **not** do is hardcode semantic levels — "device"
  is a common top level, not a schema assumption; the server treats path
  segments opaquely and groups by the dot structure + the declared stream
  boundary (D3). (Earlier drafts of this design considered name-prefix
  grouping *instead of* a stream relationship; the resolution is both — the
  dotted path is the channel's identity, and the stream is a declared boundary
  (D1/D2) the tree expands as the full qualified path (D7).)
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
REQ-stream.model; its `label` is the dedup `stream_id` string — a generic dotted
path, D3 — not a fixed `<device>.<stream>` triple.)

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
- The label is a **generic dotted path** — it may nest (`fc1.gps1`, or deeper),
  and the server treats it as an opaque declared string (it is the dedup scope
  and the tree's stream grouping), never interpreting its levels. D3's generic
  principle applies to stream names as much as channel names: nothing assumes a
  level means "device".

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

### D3 — The fully qualified channel name is a generic dotted path, and it is the unique identity

Mark (PDR, 2026-12-07): *"the fully qualified channel name (stream name +
channel) [is] unique. For example `fc1.gps1.altitude` is unique, where
`fc1.gps1` is the stream and `altitude` is the channel."* A channel's canonical
identity is therefore the **qualified name** = `<stream label>.<channel name>`
(`fc1.gps1.altitude`), and uniqueness is on that — **not** the bare channel
name. Two streams may each carry an `altitude` channel; they are distinct
channels (`fc1.gps1.altitude`, `fc2.gps1.altitude`).

How it composes, building on the shipped dedup model (a file carries the
`stream_id` label column + **bare** channel columns):

- **Derived at ingest, not carried.** The uploader names channels by their
  name **within the stream**; the stream is the session's / file's `stream_id`
  label (`fc1.gps1`); the server forms the qualified name
  `<stream label>.<channel name>`. Carrying pre-qualified column names is
  rejected: the dot is ambiguous to split (the stream label itself contains a
  dot — `fc1.gps1.altitude` could parse as stream `fc1` + channel
  `gps1.altitude`), sanitization would destroy the structure, and the
  `stream_id` column already carries the stream unambiguously.
- **Names nest generically (Mark, PDR 2026-12-07).** The dotted id is a
  **generic hierarchy of arbitrary depth**, not a fixed `device.stream.channel`
  triple: a channel's name within its stream may itself be dotted (`position`
  grouping `altitude` → `fc1.gps1.position.altitude`), and a stream label may
  be dotted too (`fc1.gps1`). The server treats every level as an opaque path
  segment and **never hardcodes a semantic level** — "device" is a common top
  level, not a schema assumption (Mark: *"the system should be generic to
  that"*). Grouping is by the dot structure + the declared stream boundary, so
  any depth works and the convention is the uploader's to choose.
- **The Iceberg column is the sanitized qualified name** — `fc1.gps1.position.altitude`
  → `fc1_gps1_position_altitude`. The run's **flat** table therefore holds a
  distinct column per qualified channel, so same-named channels under different
  streams (or different sub-groups) never collide. (Two channels sanitizing to
  one identifier stay rejected, as today.)
- **Catalog:** a channel row stores its **name within the stream** (which may be
  dotted, e.g. `position.altitude`) + its `stream_id` FK + its **stored
  `qualified_name`** (= `stream.label || '.' || name`; the bare name for the
  implicit stream). Uniqueness is **`UNIQUE (run_id, qualified_name)`** —
  Mark's rule that the fully qualified name is the unique identity, enforced per
  run. This replaces `UNIQUE (run_id, name)` (which would wrongly reject two
  streams' `altitude` channels) and also catches the cross-stream case where
  `fc1` + `gps1.altitude` and `fc1.gps1` + `altitude` would otherwise collide on
  the same qualified name.
- **Plain uploads (implicit stream `''`):** the qualified name is the channel
  name (the implicit stream contributes no prefix) → `altitude`, Iceberg column
  `altitude` — **legacy plain-file behavior preserved** exactly.
- **The tree expands the full qualified path (Mark, PDR 2026-12-07).** The
  channel tree is a **prefix trie over fully qualified names**, merging shared
  segments: `fc1.gps1` + `position.altitude` and `fc1.gps1` + `velocity` render
  as `fc1` → `gps1` → {`position` → `altitude`, `velocity`}. The **declared
  stream boundary** (the end of each stream's label path) is marked on its node —
  the dedup scope (D1), and the one semantically meaningful level, and even that
  is data (the label), not a hardcoded assumption. Sub-groups are name-derived
  display nodes, not catalog entities. The implicit stream (`''`) contributes no
  prefix, so its channels render directly under the run (D7).
- **No qualified path is a dotted prefix of another.** If one channel's qualified
  name prefixes another's (`…altitude` and `…altitude.foo`), the trie would need
  a node to be both a leaf channel and a group — ambiguous. Such a pair is
  rejected at ingest (fail loud), alongside the sanitization-collision rejection
  above.

### D4 — Additive channel evolution (generalize D16)

Relax `checkSchemaMatch` and add an evolution step, reusing the
`adoptReservedColumns` `ALTER TABLE ADD COLUMN` mechanism:

- **New channels** (in the file, not in the run table) → `ALTER TABLE … ADD
  COLUMN` each (Iceberg v2 / Trino 484, already spike-verified for reserved
  columns); the column added is the channel's **sanitized qualified name** (D3).
  The reserved `msg_id`/`stream_id` adoption becomes a special case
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
- Add `redata_ts_channels.qualified_name varchar NOT NULL` +
  **`UNIQUE (run_id, qualified_name)`**; **drop `UNIQUE (run_id, name)`** (it
  would wrongly reject two streams' same-named channels). Backfill
  `qualified_name = name` for all existing channels — they belong to the implicit
  stream, which contributes no prefix, and the old per-run name uniqueness
  already made them distinct within each run. New ingests store the derived
  qualified name (D3).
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
  name: String!          # within-stream name; may be dotted ("position.altitude")
  qualifiedName: String! # canonical identity: "<stream label>.<name>" ("fc1.gps1.position.altitude")
  stream: Stream!        # the channel's stream (populated; NOT NULL after backfill)
}
```

- `runChannels(runId:)` is unchanged in shape; channels now carry `stream`,
  `name` (within-stream, possibly dotted), and `qualifiedName` (the stored
  canonical identity, D3). A `runStreams(runId:)` query (or `Run.streams`) feeds
  the tree; the tree lazy-loads channels **per stream** (`runChannels(runId:,
  streamId:)`) and builds the **full qualified-path trie** by splitting each
  stream label and channel name on `.` (D7).
- The dedup `stream_id` label and `Stream.label` are the same string — a client
  reading either sees one concept. `qualifiedName` = `Stream.label` + `.` +
  `RunChannel.name` (the implicit stream contributes no prefix).
- **Implementation note (D6, landed):** the tree feed is the `runStreams(runId:)`
  query, not a `Run.streams` field — the bullet's sanctioned alternative, chosen
  for cost control. (Review round 3 corrected the mechanism, verified against
  the gqlgen v0.17.64 source: a field declared `resolver: true` in gqlgen.yml
  gets a resolver that receives the parent — `Streams(ctx, obj *model.Run)` —
  so the field form is workable; it would simply fire a `ListStreams` per
  parent on every selection that asks (a `runs { streams }` list pays one per
  run, nested `stream.run.streams` pays again) with no client control, while
  the query is fetched once, explicitly, by the tree.) An unknown `streamId`
  filter yields an empty list (the filter is a query), while an unknown run
  stays a loud "run not found" (the existing convention). `PlotSnapshotChannel`
  (the frozen rows) keeps its shape in this slice: a snapshot plotting
  same-named channels from different streams shows ambiguous bare-name chips —
  half-2 may add `qualifiedName` there (additive) when the tree work lands.

### D7 — Frontend tree: the full qualified-path hierarchy (run → … → channel)

`ChannelTree` becomes a **prefix trie over fully qualified channel names**
(Mark, PDR 2026-12-07: *"expand the full qualified path"*), same WAI-ARIA tree
pattern, roving tabindex, lazy-load on expand:

- **The tree merges path segments.** Each channel's qualified name is split on
  `.` into segments; shared prefixes merge into common nodes. `fc1.gps1` +
  `position.altitude` and `fc1.gps1` + `velocity` render as `fc1` → `gps1` →
  {`position` → `altitude`, `velocity`}. A leaf node is a channel; an internal
  node is a group.
- **Node kinds carry distinct icons** (Mark, PDR: *"use icons … to indicate
  streams vs runs, etc"*): run, stream, group, and channel each get their own
  Phosphor icon (the project's icon set — e.g. run `CubeIcon`, stream `WaveIcon`,
  group `FolderIcon`, channel `ActivityIcon`), so the hierarchy reads at a glance
  instead of relying on indentation alone.
- **The declared stream boundary is marked** with the accent-colored stream icon
  (the dedup scope, D1) — the one semantically meaningful level, and even that is
  data (the label), not a hardcoded "device"/"subsystem" assumption. A node can be
  one stream's boundary and another stream's internal group.
- **Sub-groups are display-only** — name-derived nodes, not catalog entities, no
  extra tables. The server never interprets a segment (generic, D3).
- **Lazy-load:** expanding a run loads the run's streams (labels) and builds the
  skeleton; expanding a stream-boundary node lazy-loads that stream's channels
  (`runChannels(runId:, streamId:)`), extending the trie below it. Scales to
  50 streams × 20 channels.
- **Implicit stream (`''`) contributes no prefix** — its channels render directly
  under the run, so legacy single-stream runs look exactly as today.
- **Leaf labels** show the channel's last segment (`altitude`) and its unit —
  **not the row count** (Mark, PDR follow-up: a row count isn't useful to see
  while browsing; it stays in the catalog and in plot-capture citations, it is
  simply not surfaced in the tree). The full qualified name is available
  (tooltip / `RunChannel.qualifiedName`). Selection to Explore is unchanged
  (leaf channels are selectable; group nodes are not plot series). The
  filter/keyboard model extends to the new levels.
- **No node is both leaf and group:** ingest rejects a qualified path that is a
  dotted prefix of another (D3), so the trie is always unambiguous.

### D8 — Client: subsume, don't parallel (seam #4)

The client's `session(run, stream=...)` **is** the stream binder: one session
uploads one stream; its `stream` label is the `Stream.label`; `session_id`
stays a transport grouping tag (a stream may have many sessions/sources — the
redundancy story). No new client concept. **Channel names may be dotted**
(nested, D3): the client pushes within-stream names (`position.altitude`) and
the session's stream label qualifies them server-side — no API change (`values`
is a dict; keys may be dotted strings). Optional polish (half 2): expose
`stream` + `qualified_name` on the client's `RunChannel` model and a
`run.streams()` helper; the upload path is unchanged (the label is already
stamped as `stream_id`).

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
- **Half 2 (frontend + client):** `ChannelTree` full qualified-path trie (D7);
  Explore **run scoping + the reusable run selector dialog** (D11); the RunInfo
  Telemetry section drops its **"Ingested channels"** table (Mark, PDR
  follow-up: redundant now that Explore is the channel browser — a flat channel
  list is unusable at the vehicle scale; the jump-to-Explore stays); client
  `stream`/`qualified_name` polish (D8); integration + Playwright e2e (tree,
  lazy-load, keyboard/ARIA, axe).

### D11 — Explore run scoping + the reusable run selector (Mark, 2026-12-07, mid-slice directive)

- The tree no longer lists **all** runs by default. Explore's tree is
  **scoped**: the default scope is empty; arriving from a run page
  (`/explore?run=<id>`) scopes to that run alone — the entry hint becomes the
  scope seed (it keeps auto-expanding the run; an unknown id is still ignored
  silently).
- A **"+" button** in the tree pane opens a **reusable run selector dialog**
  (the runs already in scope show as added). The dialog is a shared component
  with no Explore-specific logic: reusable wherever runs need choosing.
  **Layout (Mark approved the mockup, 2026-12-07): two columns** — left, the
  runs grouped **by system** in a collapsible tree with a filter that matches
  run *or* system names (a system match shows all its runs; groups force open
  while filtering; the no-system group sorts last); right, the **previewed
  run's basic info** (started, system, tags/properties, stream+channel
  contents, updated) loaded per selection through a caller-supplied `loadDetails`
  prop — the dialog stays presentational. A run row's name button (and the
  checkbox's focus, for keyboard parity) previews; the checkbox is what
  selects; multi-select + one Add commits the whole selection.
- Snapshot seeding unions the snapshot's distinct run ids into scope (the
  session gains its captured channels' context). Scope is session state —
  not URL-persisted in this slice (shareable scope is a noted follow-up).
  **Amendment (Mark, 2026-12-07): scope grows AND shrinks in a session** —
  each run row carries a remove affordance (a trailing ×; Delete/Backspace
  on the focused row is the keyboard path). Removal keeps the run's fetch
  guards, expansion keys and streams/channels cache, so re-adding restores
  its view instantly without refetching. The original "only grows" wording
  was an over-reading of the directive — Mark hit the gap in the demo.
  **Amendment 2 (Mark, 2026-12-08, post-demo): removing a run also removes
  its plotted channels.** The first amendment kept plotted channels of a
  removed run on the graph ("the plot session is independent of tree
  scope"); Mark flagged that split as the wrong default — a run leaving the
  explore tree while its series stay plotted is confusing. Now: a run with
  plotted channels confirms first (the dialog lists exactly the channels the
  plot loses, by name and unit); a run with none removes straight away.
  Confirmation drops chips and series in one client-side commit (no
  re-query — each channel aggregates independently, so the survivors are
  unaffected) and reuses the plot's busy window. This also closes CR-4-1's
  resurrection vector by construction: the removed run's channels no longer
  linger in `plotChannels` for a reactive scope union to re-add from (the
  union effect is gone regardless — scope changes only at the explicit
  entry points: the `?run=` seed, the selector dialog, the snapshot seed,
  and removal).
- Rationale: at vehicle scale a fleet-wide tree is unusable — the same reason
  the flat "Ingested channels" table goes (D10 half 2); the run page's deep
  link already carries single-run intent.

### D12 — Demo-pass UI refinements (Mark, 2026-12-08)

The first live demo of the slice (bench run: 50 streams × 20 channels)
produced four UI directives plus two defects the verification probe
surfaced on the way:

1. **Explore jump to the run header.** "Explore channels" moves from the
   Telemetry section's bottom (reachable only once jobs exist) to the run
   page's header action row — top of page, always available; still
   `/explore?run=<id>`, so Explore scopes to the run either way.
2. **Ingest jobs as three collapsible status columns.** The flat jobs
   table becomes Queued / In progress / Ingested columns — scrollable,
   height-capped — each collapsible **per column** (Mark's refinement of
   his first ask: not one section-level disclosure; a folded column keeps
   its count in the header). FAILED jobs are not "Ingested": they surface
   in a compact destructive strip above the columns, never as a fourth
   column. The In progress column re-opens on the 0→non-zero transition
   of live ingestion; a manual fold mid-burst is respected until the next
   burst. Look: a bordered card per column — option A on the 2026-12-08
   design pick page, confirmed by Mark the same day.
3. **Wheel zoom on the plot.** Scroll zooms around the cursor — a native
   non-passive `wheel` listener, because React attaches wheel passively
   and cannot preventDefault (the page would scroll while the plot
   zoomed). Exponential factor with deltaMode normalization (pixels /
   lines / pages), clamped to the data extent; zooming out past the full
   extent resets to the queried range, so `isZoomed('x')` goes false and
   D7's capture falls back to the queried range. The window rides
   `dateWindow_` like drag-zoom, so "Reload at this range" re-queries at
   the new resolution.
4. **Add-property dialog.** The always-on "Set a property" card becomes a
   small button beside the Properties heading; the dialog carries Name +
   Value, the "setting an existing name updates its value" hint, and any
   error inside itself (the dialogError pattern — a page-level callout
   would hide behind the overlay).

Defects fixed while verifying:

5. **X axis rendered epoch numbers.** dygraphs chooses its axis
   formatters from the data's shape (`isDateLike` on the first x cell):
   numeric epoch milliseconds fall back to `numberAxisLabelFormatter`
   ("1.80e+12") and `labelsUTC` never applies. The x cells are now Date
   objects — dateTicker + dateAxisLabelFormatter take over and honor
   `labelsUTC`; `dateWindow`, the crosshair and the readout stay in
   epoch ms (dygraphs converts on ingest). Pre-existing since the plot's
   introduction; the demo-pass probe surfaced it.

Open, asked and unanswered: whether the channel tree should surface the
run's **system** as a top-level tier (run → system → stream → channel) or
keep it as metadata (e.g. a muted suffix on the selector dialog's run
rows). The recommendation stands: keep the tree run-scoped — the run is
the data boundary, the system is taxonomy.

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| `redata_streams` table | exposes (internal) | `stream_id` PK, `run_id` FK cascade, `label` (the dedup `stream_id`; a **generic dotted path**, opaque; `''` = implicit run-wide), timestamps, `UNIQUE (run_id, label)` | proposed |
| `redata_ts_channels` stream + identity | exposes (internal) | `stream_id` FK → `redata_streams` (NOT NULL post-backfill, indexed `(run_id, stream_id)`); stored `qualified_name`; uniqueness `UNIQUE (run_id, qualified_name)` (replaces `UNIQUE (run_id, name)`); `iceberg_column` = the sanitized **qualified** name | proposed |
| Qualified channel name | exposes (contract) | `<stream label>.<within-stream name>` (e.g. `fc1.gps1.position.altitude`) — a **generic dotted path**, unique per run, the canonical channel identity; stored + exposed as `RunChannel.qualifiedName`; no qualified path may prefix another (D3) | proposed |
| Additive evolution | exposes (server) | new channels `ALTER ADD COLUMN` (the column added is the channel's **sanitized qualified name**); shared columns type-checked (drift → `SchemaMismatch`); extra table columns allowed; serialized per run | proposed |
| `Stream` type + `Run.streams` + `RunChannel.{stream,name,qualifiedName}` | exposes | D6; `Stream.label` = the dedup `stream_id`; `qualifiedName` = `label` + `.` + `name` | proposed |
| Channel-tree levels | exposes (frontend) | run → **full qualified-path trie** → channel, lazy, ARIA tree; shared segments merged, declared stream boundary marked, sub-groups display-only (no hardcoded semantic level) | proposed |
| Explore run scope | exposes (frontend) | the tree shows only **in-scope runs**: default empty, `?run=` seeds that run alone; "+" opens the reusable run selector dialog (searchable multi-add; in-scope runs shown as added); snapshot seeding unions its runs into scope; scope is session state (D11) | proposed |
| Per-row `stream_id` dedup label | depends | unchanged (REQ-ts.message-dedup); now equals `Stream.label` | final (shipped) |
| Run Iceberg table (flat, per run) | depends | unchanged shape; widens via evolution (qualified column names) | final |
| Client `session(run, stream=...)` | depends | subsumed as the stream binder; channel names may be dotted; no API break | final (shipped) |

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
cat: "Catalog: channels -> stream_id FK +\nqualified_name (UNIQUE per run)\nstreams per run"
gql: "GraphQL: Run.streams /\nRunChannel.{stream,name,qualifiedName}"
tree: "UI tree: full qualified-path trie\nrun -> path segments -> channel\n(stream boundary marked)"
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
   upsert the file's channels — each assigned its `stream_id`, its
   **within-stream name** (which may be dotted), and its **stored qualified
   name** (= stream label + `.` + within-stream name; the Iceberg column is the
   sanitized qualified name; `UNIQUE (run_id, qualified_name)`) — plus
   `row_count`/`ts_min`/`ts_max`. **Only the file's channels**, so per-channel
   counts stay correct.
6. **Catalog → GraphQL → UI**: channels carry their stream + qualified name;
   `Run.streams` and `RunChannel.{stream, name, qualifiedName}` feed the tree,
   which builds the **full qualified-path trie** (D7).
- **Error/edge paths**: type drift → `SchemaMismatch` (verbatim); mixed stream
  labels → job fails loud; plain files → implicit stream; a stream with no
  channels yet → not listed.

## Spikes and unknowns

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| `ALTER TABLE ADD COLUMN` on a populated Iceberg v2 table (Trino 484) | **yes** (D16 reserved-column adoption, spike-verified 2026-12-07) | ADD COLUMN works on live tables; the reserved-column path uses it in production now | D4 generalizes the proven mechanism; low risk |
| A run table widening to ~1000 columns (MERGE + Parquet + Trino query) | **yes** (2026-12-07, dev stack — the reshaped benchmark: 1 run × 50 streams × 20 channels) | one table evolved through 50 sequential ADD COLUMNs to 1003 columns (`ts` + `msg_id`/`stream_id` + 1000 channels); 50 MERGE loads (50k rows) and a redundant re-upload deduplicated 1000/1000; the catalog held all 1000 channels with exact row counts; series exact for streams 0/25/49. A same-bare-name probe (two streams sharing `altitude`/`velocity`) produced distinct qualified names, distinct Iceberg columns, and exact distinct data. Job latency min/med/max 1.0/60.0/311.0 s with 2 workers (per-run serialization; the widening table adds per-job cost) — acceptable for batch ingest | D4's additive evolution verified at vehicle scale; half-1 acceptance met; the latency profile goes to the CDR |
| Channel-name uniqueness vs. per-stream channels (D3) | analysis → **resolved by Mark's PDR note** | the fully qualified name (`<stream>.<channel path>`) is the unique identity; the Iceberg column is the sanitized qualified name, so same-named channels under different streams never collide in the flat run table | D3: uniqueness is `UNIQUE (run_id, qualified_name)` (stored; replaces `(run_id, name)`); nested dotted paths, generic (no hardcoded semantic level); tree = full qualified-path trie (D7) |
| Stream identity vs. per-run dedup scope (D1) | analysis (dedup design) | label = system-level identity, dedup scope = per run table | D1 keeps them distinct (label vs. scope), as the dedup design established |
| Backfill of historical channels (D5) | analysis → **verified live 2026-12-07** | historical channels predate labels → implicit stream; the dev DB's 53 pre-slice streams (the old 50-run benchmark fleet + 3 others) backfilled to `''` on migration, zero NULL `stream_id`/`qualified_name`, every `qualified_name = name` | D5 backfills to `''`; no re-hiving |

The one genuine unknown — **one run table widened to 1000 columns** — was the
half-1 acceptance spike (the reshaped benchmark); it **passed on 2026-12-07**
(see the table above): the mechanism, the catalog, MERGE dedup, and series
queries all hold at vehicle scale on one table.

## Test strategy (see `docs/test-plan.md`)

- **Go unit**: evolution (new channels ALTER; type drift → `SchemaMismatch`;
  extra table columns allowed; reserved-column adoption still works); stream
  resolution (label → entity; implicit `''` for plain; **mixed labels fail
  loud**); **qualified-name derivation + uniqueness** (stream label +
  within-stream name → stored qualified name; the Iceberg column is the
  sanitized qualified name; the same within-stream name under different streams
  yields distinct qualified names / Iceberg columns; the cross-stream collision
  `fc1`+`gps1.altitude` vs `fc1.gps1`+`altitude` is rejected; a qualified path
  that is a dotted prefix of another is rejected); migration backfill.
- **Store integration** (`REDATA_TEST_POSTGRES_URL`, postgres:14): `redata_streams`
  CRUD + `UNIQUE (run_id, label)`; channel `stream_id` FK + cascade +
  `(run_id, stream_id)` index; `UNIQUE (run_id, qualified_name)` (+ old
  `UNIQUE (run_id, name)` dropped); backfill of pre-existing channels to the
  implicit stream with `qualified_name = name`.
- **Client integration** (env-gated, the half-1 acceptance): **the vehicle
  shape** — 50 disjoint streams × 20 channels in **one** run (names may be
  nested); each stream's channels queryable and grouped by qualified name;
  per-stream dedup intact (redundant upload of one stream dedups, others
  unaffected); the benchmark `stress_test.py` reshaped to one-run-50-streams
  and PASSing.
- **Frontend e2e** (half 2): tree full qualified-path trie (shared segments
  merged, stream boundary marked, lazy-load, expand/collapse, keyboard/ARIA, axe
  AA); selecting a stream's channels still plots.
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

The slice shipped the PDR-passed design, with the design itself growing
mid-slice through three recorded directives — all inline above, all
Mark's: **D11** (Explore run scoping + the reusable run selector,
2026-12-07) with its **Amendment** (scope shrinks in a session) and
**Amendment 2** (removal confirms and drops the run's plotted channels,
2026-12-08, post-demo), and **D12** (demo-pass UI refinements,
2026-12-08). What follows is where the implementation refined the
approved text rather than following it literally — each recorded in the
review register with its finding.

1. **Tree markup/ARIA refinements beyond D7's literal sketch** (register
   CR-4-2/CR-4-3, round 4):
   - Empty-state notices render OUTSIDE the `role="tree"` element (a tree
     whose only children are plain text violates
     `aria-required-children`); the role element stays mounted (a
     full-height box) so "loaded empty" remains assertable — the
     deep-link unknown-run contract depends on it.
   - `aria-level` is depth-based in the rendered trie: run=1, group=2,
     boundary=3 (under a group), leaf=4 — D7's sketch described a flatter
     contract; the register's disposition records the real one.
   - The boundary mark is an sr-only " stream" suffix in the accessible
     name (the waveform icon is aria-hidden).
2. **Run-selector list height pinned** (`h-72`; register observation +
   `b7d495b`): D11's mockup had a content-height list. The dialog is
   translate-centered, so a content-height list let the preview panel
   resize — and re-center — the dialog mid-click, swallowing real clicks
   on a run checkbox (reproduced 10/10 on the production bundle; dev
   6/10). Pinning the list height makes the dialog's layout height
   provably constant across filter → preview; side benefit: filtering no
   longer collapses the dialog under the cursor. Residual (recorded,
   deferred): the stacked `<sm` layout still re-centers on preview.
3. **D8 client surface as designed, minus two polish items** — deferred
   at D8, scheduled as a follow-up slice by the CDR (Mark, 2026-12-08):
   `Series.values` keyed by bare channel name, and `run_channels` without
   the stream filter GraphQL already supports.

The dataflow diagram (above) was reviewed at CDR: still accurate — the
UI-tree node and the per-boundary lazy load it implies shipped as drawn;
D11 scoping is UI state over the same flows.

## Requirements traceability (see `docs/test-plan.md`)

The matrix mapping REQ-stream.model (+ the compat constraint and the built-upon
REQ-ts.message-dedup / REQ-ts.table-per-run) to verifying checks is maintained
in `docs/test-plan.md`; it is the required CDR artifact and is not copied here.
(The matrix rows for this slice are added at implementation, per the
slice's test-plan update.)

## Reviews (see `pdr.md` / `cdr.md` in this folder)

| Review | Record   | Date       | Outcome |
| ------ | -------- | ---------- | ------- |
| PDR    | `pdr.md` | 2026-12-07 | Pass    |
| CDR    | `cdr.md` |            |         |
