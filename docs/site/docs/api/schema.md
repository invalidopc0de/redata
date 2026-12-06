# GraphQL Schema

<!-- GENERATED FILE — do not edit by hand.
     Source: redata-server/graph/schemas/schema.graphqls
     Regenerate: cd docs && yarn sync-schema (also runs on start/build). -->

```graphql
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
