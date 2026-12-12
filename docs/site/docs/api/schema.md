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

# A run's declared property. reData is config-agnostic (REQ-arch): which
# properties exist is the source's business, and the server stores them
# verbatim. The mechanism stays for genuinely run-level values (the demo
# run's config_hash remains one); the enum label map that once rode here
# moved to the CHANNEL — RunChannel.metadata carries it, the source
# system's encoding being a property of the channel, not of the run.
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
  # (channel-types Option 2): "tinyint"/"smallint"/"integer"/"bigint"/
  # "real"/"double"/"boolean"/"decimal(p, s)" — decimals carry the
  # space, exactly as the ingest path renders them. Null means "not
  # recorded" — channels registered before the column existed — and
  # readers fall back to float formatting (the same "null means not
  # computed or unsupported" honesty the stats fields use). The coarse
  # display kind is derived read-side.
  valueType: String
  # The channel's declared metadata object as a JSON string (the
  # round-2 follow-up): the source system's per-channel declarations the
  # ingest contract carries — today the enum label map under "enum_map"
  # ({"0": "PAD_HOLD", "1": "IGNITION", ...}), which lived in the run's
  # properties until the map moved to the channel it encodes. Always
  # present: an undeclared channel reads as "{}" (the column is NOT
  # NULL DEFAULT '{}').
  metadata: String!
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

#
# Reviews (reviews design D1-D12): the wire vocabulary is pyreviewer's —
# check status pass/fail/error/skip, severity error/warning, verdict
# pass/fail/incomplete, lifecycle running → complete — and reData owns the
# server side. createReview ← review_started, recordCheckResult ←
# result_recorded, finishReview ← review_finished. There is no verifications
# table: a verification exists the moment its first check row lands
# (derived, ordered by first-recorded), and its status is the aggregate
# over its checks (D3). Check recording is idempotent on the natural key
# (D8): a retried mutation cannot duplicate a check row.
#

# A review's lifecycle (D3): running from createReview until finishReview.
# pyreviewer's PENDING state never crosses the wire — review_started fires
# as the review begins running.
enum ReviewStatus {
  RUNNING
  COMPLETE
}

# A finished review's overall verdict (pyreviewer's Verdict).
enum ReviewVerdict {
  PASS
  FAIL
  INCOMPLETE
}

# A check result's state (pyreviewer's Status).
enum CheckStatus {
  PASS
  FAIL
  ERROR
  SKIP
}

# A check's severity (pyreviewer's Severity): error (the default — an
# ERROR-severity FAIL fails the review's verdict) or warning (visible,
# never verdict-changing).
enum CheckSeverity {
  ERROR
  WARNING
}

# A verification's status: the D3 aggregate over its checks — any
# ERROR-severity FAIL → FAIL; else any ERROR status → ERROR; else any
# FAIL at warning severity → WARNING; else any PASS → PASS; else SKIP.
enum VerificationStatus {
  PASS
  FAIL
  ERROR
  WARNING
  SKIP
}

# One recorded check result (reviews design D2). Its identity is the
# natural key — review, verification, check, params, recorded_at (D8);
# there is no surrogate id.
type ReviewCheck {
  verification: String!
  check: String!
  # The check's params as a JSON string (pyreviewer's CheckResult.params);
  # "{}" when the check carries none.
  params: String!
  status: CheckStatus!
  severity: CheckSeverity!
  message: String!
  # Structured evidence as a JSON string; null when the check recorded
  # none.
  details: String
  recordedAt: String!
  # The offending anchors the check reported (reviews amendment A2):
  # ordered, channel by name within the run's streams; empty when the
  # check recorded none (a check without offenses renders as today).
  offenses: [OffenseAnchor!]!
  # Anchors the record-time cap cut off (A2 addendum): 0 when the author
  # stayed under the cap, else the count beyond it — surfaced, never
  # silently dropped.
  offensesTruncated: Int!
}

# One offending anchor on a check result (reviews amendment A2): the
# channel by name within the run's streams and the time span it covers;
# `to` null for a point anchor. Times at the shared microsecond RFC3339
# layout (the catalog bounds' shape).
type OffenseAnchor {
  channel: String!
  from: String!
  to: String
}

# An offense anchor as the wire carries it (RecordCheckResultInput):
# RFC3339 times, normalized to the stored layout server-side.
input OffenseAnchorInput {
  channel: String!
  from: String!
  to: String
}

# A review's verification, derived from its check rows (D2): it exists the
# moment its first check lands, ordered by first-recorded. Its status is
# the aggregate over its checks (D3).
type ReviewVerification {
  name: String!
  status: VerificationStatus!
  firstRecordedAt: String!
  checks: [ReviewCheck!]!
}

# One review session against a run. The status is the client's lifecycle;
# the verdict is null until the review finishes. schemaVersion rides per
# review (D9): stored and reported, never rejected — pyreviewer's
# SCHEMA_VERSION starts at 1. Producer identity (pyreviewer's own
# review_id) lives in metadata under "producer_id" (D10).
type Review {
  id: ID!
  runId: ID!
  run: Run!
  name: String!
  status: ReviewStatus!
  verdict: ReviewVerdict
  startedAt: String!
  finishedAt: String
  # The review's metadata object as a JSON string ("{}" when none).
  metadata: String!
  schemaVersion: Int!
  # The creator's IdP subject (reviews design A5: the delete gate is
  # creator-or-admin); null for reviews created before authorship existed
  # — admin-deletable only.
  createdBy: String
  # The review's verifications, derived from the check rows and ordered by
  # first-recorded (D2), each with its checks.
  verifications: [ReviewVerification!]!
}

# A raw file kept with a run (artifacts design D1/D2): the metadata row;
# the bytes live in the object store and stream back through the REST
# download (upload is REST too — binary does not belong in the GraphQL
# body). sha256 is computed server-side during the upload (D4);
# uploadedBy is the uploader's IdP subject, which the UI resolves to a
# name through the users query.
type Artifact {
  id: ID!
  runId: ID!
  name: String!
  sizeBytes: Int64!
  sha256: String!
  contentType: String
  uploadedBy: String!
  # The upload time at the shared six-digit microsecond layout — the same
  # shape the catalog bounds and tag anchors carry, so the UI's epoch
  # parser is one function.
  uploadedAt: String!
}

# Review creation (reviews design D1): createReview ← review_started. The
# lifecycle is a reviewer-tier write (the confirmed capability mapping);
# the creator rides the row for the delete gate (A5).
input CreateReviewInput {
  runId: ID!
  name: String!
  # pyreviewer's SCHEMA_VERSION; defaults to 1 (D9). Stored and reported,
  # never rejected.
  schemaVersion: Int
  # The review's metadata object as a JSON string; defaults to "{}". The
  # sink adapter records pyreviewer's review_id under "producer_id" (D10).
  metadata: String
  # When the review started (RFC3339; the review_started event carries
  # it); defaults to the server's clock.
  startedAt: String
}

# Check recording (reviews design D1/D8): recordCheckResult ←
# result_recorded (the CheckResult dict). Idempotent on the natural key —
# a retried mutation cannot duplicate the check row.
input RecordCheckResultInput {
  reviewId: ID!
  verification: String!
  check: String!
  # The check's params as a JSON string; defaults to "{}".
  params: String
  status: CheckStatus!
  # Defaults to ERROR (pyreviewer's default severity).
  severity: CheckSeverity
  message: String!
  # Structured evidence as a JSON string; null records none.
  details: String
  # Offending anchors (reviews amendment A2): an ordered list of
  # {channel, from, to} spans; `to` null for a point anchor. The server
  # caps the list at 1000 anchors per check result and records the
  # overflow count (offensesTruncated) — never silently dropped.
  offenses: [OffenseAnchorInput!]
  # The result's recorded time (RFC3339; pyreviewer's CheckResult.
  # timestamp). Part of the natural key (D8): a retried mutation resends
  # the same value and cannot duplicate the row. Absent = the server's
  # clock, which makes a retry non-idempotent — the sink adapter always
  # supplies the event's timestamp.
  recordedAt: String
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
  # (exact match on the pair; a key with no value is ignored, not an
  # empty-value match). limit/offset page the result, newest first.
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
  # One review with its derived verifications and their checks; null when
  # unknown (the plotSnapshot not-found convention — the board's deep link
  # lands on a not-found state).
  review(id: ID!): Review
  # Every review, newest first. With runId: that run's reviews — running
  # and finished (reviews design D6: the Run info section groups them by
  # status); an unknown run is a "run not found" error (the annotations
  # convention). Without: every review on the instance — the board's
  # column 1 lists them all (amendment A4), the board polls while any
  # review runs (D4).
  reviews(runId: ID): [Review!]!
  # The run's artifacts, newest upload first (artifacts design D2: the
  # list is GraphQL; upload and download are REST, D2). An unknown run is
  # a "run not found" error (the annotations convention).
  artifacts(runId: ID!): [Artifact!]!
  # The account's API tokens (auth design "API tokens"): name and issue
  # date only — the plaintext is shown once at issue and never read back.
  apiTokens: [ApiToken!]!
  # The caller's own authorization posture (auth design "Roles"): the wall
  # admits any signed-in user; roles gate writes and management. isAdmin is
  # the instance tier — the matrix's admin, and the role-management gate.
  me: Me!
  # The users who have signed in at least once (auth design "Roles": there
  # is no standalone user administration in v1 — users appear by logging
  # in). Instance admins only.
  users: [User!]!
  # The v5 RBAC model (design.md): the admin surface's reads. Instance
  # admins only — the page is a global surface.
  rbacRoles: [RbacRole!]!
  rbacRoleMembers: [RbacRoleMember!]!
  rbacTags: [RbacTag!]!
  rbacTagGrants: [RbacTagGrant!]!
  # The mirrored Keycloak group names — the add-member control's group
  # source (membership lives in Keycloak; re:Data mirrors the names
  # login claims carry). Instance admins only.
  keycloakGroups: [String!]!
  # The probe: what can this subject do on this object? Runs the same
  # resolution the enforcement seams run (design.md: "Enforcement").
  # Instance admins only.
  capabilityProbe(
    subject: ID!
    objectType: TaggableObject!
    objectId: ID!
  ): CapabilityProbe!
  # The caller's own state bundle (auth design "Per-user state"):
  # per-user by the session subject — there is no cross-user read.
  state: UserState!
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
  # Review lifecycle (reviews design D1): createReview ← review_started,
  # recordCheckResult ← result_recorded, finishReview ← review_finished.
  # Any authenticated user may drive them (D7 — no role gate in v1).
  createReview(input: CreateReviewInput!): Review!
  # Idempotent on the natural key (D8): a retried mutation cannot duplicate
  # the check row.
  recordCheckResult(input: RecordCheckResultInput!): ReviewCheck!
  finishReview(id: ID!, verdict: ReviewVerdict!, finishedAt: String): Review!
  # Deleting a review permanently (reviews design A5): the review's check
  # rows — and with them their offenses — are deleted with it. Gated
  # creator-or-admin (NULL author: admin only); the UI confirms the
  # deletion with the destructive idiom. No undo in v1.
  deleteReview(id: ID!): Boolean!
  # API token issue (auth design "API tokens"): the plaintext rides the
  # answer ONCE — the store keeps only its sha256, and no later read
  # returns it. No scopes in v1: a token is the user's full access.
  issueApiToken(name: String!): ApiTokenIssue!
  # Revokes one of the caller's own tokens. An unknown, foreign, or
  # already-revoked id is a "token not found" error (the loud-reference
  # convention).
  revokeApiToken(id: ID!): Boolean!
  # Role management (design.md: "The model"): create a domain role; add
  # or remove a member — a user's subject, or a Keycloak group name
  # (membership lives in Keycloak; the attachment lives here). Instance
  # admins only.
  createRbacRole(name: String!): RbacRole!
  addRbacRoleMember(roleId: ID!, kind: MemberKind!, member: String!): Boolean!
  removeRbacRoleMember(roleId: ID!, kind: MemberKind!, member: String!): Boolean!
  # Tag management: each tag names one owner role and grants roles to
  # tiers. Instance admins only.
  createRbacTag(name: String!, ownerRoleId: ID!): RbacTag!
  setRbacTagOwner(tagId: ID!, ownerRoleId: ID!): RbacTag!
  setRbacTagGrant(
    tagId: ID!
    tier: Tier!
    roleId: ID!
    granted: Boolean!
  ): Boolean!
  # Tag application (design.md): tags apply to runs, systems, and groups
  # from the object's own page — the tag's owner role may apply or lift
  # it; an instance admin may do either with any tag.
  applyRbacTag(
    tagId: ID!
    objectType: TaggableObject!
    objectId: ID!
  ): Boolean!
  removeRbacTag(
    tagId: ID!
    objectType: TaggableObject!
    objectId: ID!
  ): Boolean!
  # Replaces the caller's whole state bundle (auth design "Per-user
  # state") and returns what is now stored. The client owns the bundle;
  # the write replaces, it does not merge.
  putState(input: StateInput!): UserState!
}

# An API token's metadata (auth design "API tokens"). The plaintext is
# shown once at issue; the database keeps only its sha256, so no read can
# ever return it.
type ApiToken {
  id: ID!
  name: String!
  createdAt: String!
}

# The issue result: the token's metadata plus the plaintext, shown once.
type ApiTokenIssue {
  token: ApiToken!
  plaintext: String!
}

# The caller's own authorization posture (auth design "Roles"). The
# subject is the caller's identity — the e2e fixture reads it to seed the
# second actor's roles without guessing among same-email rows. name and
# email are the display identity for the account chip — the auth user row
# the login upserts from the id-token claims; both are nullable, and the
# frontend falls back name → email → subject.
type Me {
  subject: ID!
  isAdmin: Boolean!
  name: String
  email: String
}

# A user who has signed in at least once (auth design "Roles").
type User {
  subject: ID!
  email: String!
  name: String!
}

#
# The v5 RBAC model (design.md): domain roles with user and Keycloak-group
# members, tags that name one owner role and grant roles to tiers, tag
# applications over runs/systems/groups, and the probe that runs the same
# resolution the enforcement seams run. Group membership lives in
# Keycloak — re:Data mirrors the group names seen in login claims and
# stores only the role attachments.
#

# One of the five capability bundles (design.md: "Tier semantics"). Tiers
# are independent bundles, not a ladder: a tag grants roles to each tier
# separately, and an object's effective permission is the UNION of every
# tier the user holds on that object's tags.
enum Tier {
  VIEWER
  REVIEWER
  UPLOADER
  EDITOR
  ADMIN
}

# Whether a role member is a user (the IdP subject) or a Keycloak group
# (the mirrored name — membership lives in Keycloak).
enum MemberKind {
  USER
  GROUP
}

# The kind of object a tag applies to.
enum TaggableObject {
  RUN
  SYSTEM
  GROUP
}

# A domain role (avionics-engineer, operator, …). Members are users or
# Keycloak groups; only the attachment lives here.
type RbacRole {
  id: ID!
  name: String!
}

# One role attachment: the role carries the member.
type RbacRoleMember {
  roleId: ID!
  kind: MemberKind!
  # A user's subject, or the Keycloak group name.
  member: String!
}

# A classification tag: one owner role (whose members may apply it to
# runs, systems, and groups) and per-tier role grants.
type RbacTag {
  id: ID!
  name: String!
  owner: RbacRole!
}

# One (tag, tier) → role grant.
type RbacTagGrant {
  tagId: ID!
  tier: Tier!
  role: RbacRole!
}

# The probe's per-tag answer: the object's effective tag — own or
# inherited — and the ancestor it reaches through from.
type ProbeTag {
  name: String!
  # null = the object's own tag; else the ancestor it is inherited from.
  inheritedFrom: String
}

# One grant the subject holds behind a tier: the role carries it, and the
# ways record how the subject holds that role.
type ProbeGrant {
  tagName: String!
  roleName: String!
  direct: Boolean!
  groups: [String!]!
}

# One tier of the probe: granted or not, with the grants behind it. The
# probe prints the tiers that are NOT granted too — the compiled answer
# shows its holes.
type ProbeTier {
  tier: Tier!
  granted: Boolean!
  grants: [ProbeGrant!]!
}

# The probe's answer: the same resolution the enforcement seams run
# (design.md: "Enforcement") — not a second opinion about it.
type CapabilityProbe {
  subject: String!
  # True for the instance-admin posture (every capability).
  fullAccess: Boolean!
  # The object's effective tags, nearest first (own, then inherited).
  tags: [ProbeTag!]!
  # Every tier, granted or not.
  tiers: [ProbeTier!]!
  # The union's capabilities, canonical order.
  capabilities: [String!]!
}

# A saved view (run-browser D6): the name and the filter param set it
# applies (a URLSearchParams string; the view's own name never rides
# along).
type SavedView {
  name: String!
  params: String!
}

input SavedViewInput {
  name: String!
  params: String!
}

# The per-user state bundle (auth design "Per-user state"): favorites
# order, saved views, hidden preset names — one jsonb row per user. The
# whole bundle reads and writes as one: single writer per user, no merge
# semantics in v1.
input StateInput {
  favorites: [String!]!
  views: [SavedViewInput!]!
  hiddenPresets: [String!]!
}

type UserState {
  favorites: [String!]!
  views: [SavedView!]!
  hiddenPresets: [String!]!
}
```
