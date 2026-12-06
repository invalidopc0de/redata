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
}

type Run {
  id: ID!
  name: String!
  system: System
  properties: [RunProperty!]!
  createdAt: String!
  updatedAt: String!
}

type RunProperty {
  id: ID!
  run: Run!
  name: String!
  value: String!
}

# Telemetry channel: one value column discovered in a run's ingested Parquet
# files. The samples live in Iceberg; this row is the catalog entry the
# channel tree and plot queries resolve ids against.
type RunChannel {
  id: ID!
  run: Run!
  name: String!
  unit: String
  sourceColumn: String!
  rowCount: Int64
  tsMin: String
  tsMax: String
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
  chunkId: ID
  sessionId: ID
  createdAt: String!
  updatedAt: String!
}

# Plot query input: time bounds are RFC3339 (the schema's timestamp
# convention); buckets clamps server-side to 1..10000 (default 1200).
input SeriesInput {
  channelIds: [ID!]!
  from: String!
  to: String!
  buckets: Int
}

# One channel's server-side-downsampled series. Timestamps is the complete
# bucket axis (Unix epoch seconds); Values is the same length with null
# where a bucket holds no samples (dygraphs renders gaps natively).
type Series {
  channel: RunChannel!
  timestamps: [Float!]!
  values: [Float]!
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
  run(id: ID!): Run
  runs(limit: Int, offset: Int): [Run!]!
  runProperties(runId: ID!): [RunProperty!]!
  runChannels(runId: ID!): [RunChannel!]!
  ingestJobs(runId: ID!): [IngestJob!]!
  ingestJob(id: ID!): IngestJob
  series(input: SeriesInput!): [Series!]!
}

type Mutation {
  createSystem(input: NewSystem!): System!
  createRun(input: NewRun!): Run!
  updateRun(input: UpdateRun!): Run!
  deleteRun(id: ID!): Boolean!
  setRunProperty(input: NewRunProperty!): RunProperty!
  updateRunProperty(input: UpdateRunProperty!): RunProperty!
  deleteRunProperty(id: ID!): Boolean!
}
```
