# GraphQL Schema

<!-- GENERATED FILE — do not edit by hand.
     Source: redata-server/graph/schemas/schema.graphqls
     Regenerate: cd docs/site && yarn sync-schema (also runs on start/build). -->

```graphql
# 64-bit integers (upload sizes, row counts) exceed GraphQL's Int32.
scalar Int64

type System {
  id: ID!
  name: String!
  # The system's owning SystemGroup (run-browser D1); null = implicit root.
  groupId: ID
}

# Recursive grouping node over systems (run-browser D1): a location, a type
# ("Launch Sites"), etc. Names are unique per parent (roots too — a partial
# unique index covers them). The wire shape is FLAT: the client assembles
# the tree from parentId (direction-round card 3). Counts are subtree
# rollups over the group's descendants' systems and their runs.
type SystemGroup {
  groupId: ID!
  name: String!
  parentId: ID # null = root
  systemCount: Int! # subtree rollup
  runCount: Int! # subtree rollup
}

type Run {
  id: ID!
  name: String!
  system: System
  properties: [RunProperty!]!
  createdAt: String!
  updatedAt: String!
}

# Logical data stream: a run's disjoint data sources. The label IS the
# dedup stream_id value stamped on the run table's rows; "" is the
# implicit run-wide stream that plain uploads land in. A run's streams
# share one Iceberg table, which widens as each stream's files arrive
# (stream-hierarchy design D1/D4). The tree feeds off `runStreams` and
# lazy-loads channels per stream (`runChannels(runId:, streamId:)`).
type Stream {
  id: ID!
  run: Run!
  label: String! # the dedup stream_id value; "" = implicit run-wide stream
  channelCount: Int!
  createdAt: String!
}

type RunProperty {
  id: ID!
  run: Run!
  name: String!
  value: String!
}

# Telemetry channel: one value column discovered in a run's ingested Parquet
# files. The samples live in Iceberg; this row is the catalog entry the
# channel tree and plot queries resolve ids against. A channel belongs to
# exactly one stream; its canonical identity is the qualified name
# (<stream label>.<within-stream name>), unique per run.
type RunChannel {
  id: ID!
  run: Run!
  name: String! # within-stream name; may be dotted ("position.altitude")
  qualifiedName: String! # canonical identity: "<stream label>.<name>"
  stream: Stream! # the channel's stream (populated; NOT NULL after backfill)
  unit: String
  sourceColumn: String!
  # The Iceberg/Trino column type the channel was registered with
  # (channel-types Option 2): "integer"/"bigint"/"double"/"real"/
  # "decimal(p,s)"/"boolean". Null means "not recorded" — channels
  # registered before the column existed — and readers fall back to float
  # formatting (the same "null means not computed or unsupported" honesty
  # the stats fields use). The coarse display kind is derived read-side.
  valueType: String
  rowCount: Int64
  tsMin: String
  tsMax: String
  # Sampled channel statistics (timestamp-precision D7-D9): computed lazily
  # on the first read after a data change and cached until the channel's
  # row count or max timestamp moves. Null means "not computed or
  # unsupported" — a channel with no inter-sample intervals (a single
  # sample, or all samples sharing one timestamp) has no rate, a
  # continuous or noisy channel has no quantization step, and a server
  # without a timeseries backend computes nothing. sampleRateHz is the
  # inverse of the mean sampled inter-sample interval; deltaMeanNs/
  # deltaStddevNs are the interval distribution (standard deviation with
  # ddof=1) the gap rule consumes; quantizationStep is the uniform grid
  # spacing of a quantized channel's values.
  sampleRateHz: Float
  deltaMeanNs: Float
  deltaStddevNs: Float
  quantizationStep: Float
  createdAt: String!
}

enum IngestJobStatus {
  RECEIVED
  INGESTING
  COMPLETE
  FAILED
}

type IngestJob {
  id: ID!
  run: Run!
  filename: String!
  sizeBytes: Int64!
  status: IngestJobStatus!
  error: String
  channelCount: Int
  timeColumn: String
  # Rows a MERGE dedup load discarded (staged minus inserted; design D15).
  # Null when the job never took the dedup path (its file carried no
  # msg_id); 0 means the path ran and discarded nothing.
  deduplicatedRows: Int64
  chunkId: ID
  sessionId: ID
  createdAt: String!
  updatedAt: String!
}

# Plot query input: time bounds are RFC3339 (the schema's timestamp
# convention; fractional seconds are accepted — microsecond precision,
# timestamp-precision D5); buckets clamps server-side to 1..10000
# (default 1200) and sizes microsecond-wide buckets (ceil(span/buckets),
# floored at 1 us — plot-resolution D2, extended by timestamp-precision
# D5). The frontend's live default is derived from the plot's rendered
# pixel width (one bucket per pixel column).
input SeriesInput {
  channelIds: [ID!]!
  from: String!
  to: String!
  buckets: Int
}

# Snapshot capture input: the plotted channels in plot order plus the
# queried range and resolution. No `name`: capture is one click (D7);
# naming removed entirely (round 6).
input PlotSnapshotInput {
  channelIds: [ID!]! # the plotted channels, in plot order; <= series.MaxChannels (20)
  from: String! # RFC3339 UTC - the QUERIED range (identical for the capturing user
  to: String! # and the snapshot - D7 zoom refinement)
  buckets: Int # optional; default 1200; clamped 1..10000 (series rules)
  zoomFrom: String # optional RFC3339 UTC - the visible zoom window when the
  zoomTo: String # user was zoomed; both-or-neither; absent when unzoomed
}

# One channel's server-side-downsampled series. Buckets are
# microsecond-wide (ceil(span/buckets), floored at 1 us); Timestamps is
# the complete bucket axis (Unix epoch seconds, microsecond-anchored) and
# TimestampsUs the same axis as exact integer epoch-microseconds — the
# render unit stays epoch seconds, exact-value consumers (cursors,
# calibration, sub-ms reads) use the integer field; the two never
# disagree (timestamp-precision D4). Values is
# the per-bucket AVG; ValuesMin/ValuesMax are the per-bucket min and max —
# the envelope a plot draws as a band around the avg centerline. All three
# are the same length with null where a bucket holds no samples (dygraphs
# renders gaps natively); a filled bucket satisfies min <= avg <= max.
type Series {
  channel: RunChannel!
  timestamps: [Float!]!
  timestampsUs: [Float!]! # same axis, exact integer epoch-microseconds (Float carries integers < 2^53 exactly)
  values: [Float]!
  valuesMin: [Float]!
  valuesMax: [Float]!
}

# Frozen catalog rows - labels/units/run identity as captured. The view
# labels chips from these (renames after capture don't leak in); the series
# DATA is not stored and is re-queried on open via the existing `series`
# query, so no frozen series wire type is needed.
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

# A frozen plot definition behind a short code: the channels, range, and
# bucket count captured together, plus the visible zoom window when the
# capture was zoomed (null when unzoomed). A snapshot is FULLY IMMUTABLE
# (D7, round 6): no field can be modified, and there is no name.
type PlotSnapshot {
  code: String!
  createdAt: String!
  from: String!
  to: String!
  buckets: Int!
  zoomFrom: String
  zoomTo: String
  channels: [PlotSnapshotChannel!]!
  # The run's tags frozen at capture (annotations design D3): ALL of the
  # captured runs' tags as of capture time, ordered by start then name.
  # Replay seeds THIS set and never queries the live table, so changes
  # after capture cannot leak. Old snapshots carry the empty list (tags
  # did not exist when they were captured).
  tags: [Annotation!]!
}

# One metadata key/value pair of a tag (annotations design D2): the open
# key set. The tag's metadata list is ordered — insertion order, preserved
# end to end (a JSONB array in storage, list order on the wire).
type KeyValue {
  key: String!
  value: String!
}

# The input twin of KeyValue: GraphQL input positions accept scalars,
# enums, and INPUT objects only — an object type cannot ride inside a list
# in an input, so the input shape gets its own type (the design's
# `[KeyValue!]` in input positions is not spec-valid as written).
input KeyValueInput {
  key: String!
  value: String!
}

# A run-scoped tag (annotations design D1): an anchor — start at the
# storage time precision plus an optional end (a span when the end is set,
# a point when it is not) — an optional channel association (null = a
# run-level tag), a required non-empty name, and ordered key/value
# metadata. Times render as the same RFC3339-with-fraction strings the
# catalog bounds use (store.TsBoundLayout), so the UI's epoch parser is one
# function.
type Annotation {
  id: ID!
  runId: ID!
  channelId: ID
  start: String!
  end: String # null = a point; set = a span from start to end
  name: String!
  metadata: [KeyValue!]!
  createdAt: String!
  updatedAt: String!
}

# Tag creation input (annotations design D2). Rejections per REQ-ann.create
# surface as GraphQL errors with the verbatim reason: empty name,
# unparseable time, end before start, unknown run or channel.
input AnnotationInput {
  runId: ID!
  start: String! # RFC3339, fractional seconds accepted
  end: String # optional; a span when set, rejected when before start
  channelId: ID # optional channel association; must belong to runId
  name: String!
  metadata: [KeyValueInput!]
}

# Placeholders for future roadmap items (run tags, blobs). Nothing queries
# them yet, so they need no resolvers.
type RunTag {
  id: ID!
  run: Run!
  value: String!
}

union BlobParent = Run | System

type Blob {
  id: ID!
  parent: BlobParent!
  name: String!
  data_location: String!
}

input NewSystem {
  name: String!
}

input NewRun {
  name: String!
  systemId: ID
}

input UpdateRun {
  id: ID!
  name: String!
}

input NewRunProperty {
  runId: ID!
  name: String!
  value: String!
}

input UpdateRunProperty {
  id: ID!
  value: String!
}

type Query {
  systems: [System!]!
  # The group tree, flat; the client assembles the hierarchy from parentId
  # (direction-round card 3). Read-only in v1 — the tree is migration-seeded
  # deploy data (card 2).
  groups: [SystemGroup!]!
  run(id: ID!): Run
  # Faceted run listing (run-browser D2). Every filter is optional and they
  # combine with AND: systemId, groupId (subtree rollup — the runs of the
  # group's subtree's systems), name (case-insensitive substring), from/to
  # (inclusive created_at bounds, RFC3339), propertyKey+propertyValue
  # (exact match; the value alone is ignored). limit/offset page the result,
  # newest first.
  runs(
    limit: Int,
    offset: Int,
    systemId: ID,
    groupId: ID,
    name: String,
    from: String,
    to: String,
    propertyKey: String,
    propertyValue: String
  ): [Run!]!
  runProperties(runId: ID!): [RunProperty!]!
  # The run's streams, implicit '' first (label order), each with its
  # channel count; streams with no channels are not listed. An unknown
  # run is a "run not found" error (the runChannels convention).
  runStreams(runId: ID!): [Stream!]!
  # The run's channels (lazy-loads on tree expand). streamId filters to
  # one stream's channels — the tree's per-stream lazy load; an unknown
  # streamId yields an empty list (the filter is a query, the run stays
  # a loud reference). An unknown run is a "run not found" error.
  runChannels(runId: ID!, streamId: ID): [RunChannel!]!
  ingestJobs(runId: ID!): [IngestJob!]!
  ingestJob(id: ID!): IngestJob
  series(input: SeriesInput!): [Series!]!
  # The frozen definition by short code; null when unknown (run-not-found
  # convention -> the view's not-found state).
  plotSnapshot(code: String!): PlotSnapshot
  # The run's citation count: how many plot snapshots' frozen channels
  # carry the run's id (review documents cite runs through snapshots —
  # run-browser's "Found via" provenance). Unknown runs count zero.
  snapshotCitations(runId: ID!): Int!
  # The run's tags, ordered by start then name (annotations design D2).
  # An unknown run is a "run not found" error (the runChannels convention).
  annotations(runId: ID!): [Annotation!]!
}

type Mutation {
  createSystem(input: NewSystem!): System!
  createRun(input: NewRun!): Run!
  updateRun(input: UpdateRun!): Run!
  deleteRun(id: ID!): Boolean!
  setRunProperty(input: NewRunProperty!): RunProperty!
  updateRunProperty(input: UpdateRunProperty!): RunProperty!
  deleteRunProperty(id: ID!): Boolean!
  # Captures the plot definition: resolves ids, freezes the catalog rows,
  # stores under a fresh short code. Never touches the lakehouse. This is
  # the ONLY snapshot mutation — snapshots are fully immutable (D7, round
  # 6; renamePlotSnapshot was removed).
  createPlotSnapshot(input: PlotSnapshotInput!): PlotSnapshot!
  # Tag management (annotations design D2/D6). Rejections per REQ-ann.create
  # surface as GraphQL errors with the verbatim reason. Update applies the
  # given fields only (name and/or metadata); delete is permanent, the UI
  # confirming it with the destructive idiom.
  createAnnotation(input: AnnotationInput!): Annotation!
  updateAnnotation(id: ID!, name: String, metadata: [KeyValueInput!]): Annotation!
  deleteAnnotation(id: ID!): Boolean!
}
```
