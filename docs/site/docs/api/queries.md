---
sidebar_position: 2
---

# Queries

All queries below are implemented and verified (see the
[overview](../index.md) status table). Conventions that apply to all of
them — id validation, clamping, null-vs-error semantics — are on the
[conventions page](index.md).

Unless noted, every example is runnable verbatim against a local instance
(`http://localhost:8080/query`) started as described in
[Development](../development.md).

## `systems`

All systems, ordered by name. Used to populate the "system" picker when
creating a run.

```graphql
query {
  systems {
    id
    name
  }
}
```

```json
{
  "data": {
    "systems": [
      {"id": "9f1b...", "name": "Zephyr engine stand"}
    ]
  }
}
```

Returns `[]` when no systems exist. Never errors for absence.

## `run(id)`

One run by id, fully loaded: its system (or `null`) and its properties.

```graphql
query($id: ID!) {
  run(id: $id) {
    id
    name
    system { id name }
    properties { id name value }
    createdAt
    updatedAt
  }
}
```

```json
{
  "data": {
    "run": {
      "id": "cf90b01b-65cd-4fb3-ad0e-a3ac76f7f4f4",
      "name": "hot fire #7",
      "system": {"id": "3c2a...", "name": "Zephyr engine stand"},
      "properties": [{"id": "77d1...", "name": "thrust", "value": "12k lbf"}],
      "createdAt": "2026-12-05T00:12:41Z",
      "updatedAt": "2026-12-05T00:12:41Z"
    }
  }
}
```

- Unknown id → `{"data": {"run": null}}` — **not** an error.
- Malformed id → error `invalid id: must be a UUID`.
- `run.system` is `null` when the run has no system.

## `runs(limit, offset)`

Runs newest first, fully loaded (system + properties included). This is the
backing query for the Home and Search pages.

```graphql
query {
  runs(limit: 50) {
    id
    name
    createdAt
    system { name }
  }
}
```

```json
{
  "data": {
    "runs": [
      {"id": "cf90...", "name": "hot fire #7 (rerun)", "createdAt": "2026-12-05T00:12:41Z", "system": {"name": "Zephyr engine stand"}},
      {"id": "b41e...", "name": "static fire #1", "createdAt": "2026-12-04T23:58:02Z", "system": null}
    ]
  }
}
```

- `limit` defaults to `50`, clamped to `1..500`; `offset` defaults to `0`,
  negatives clamp to `0`. Out-of-range pages return `[]`.
- Ordering is deterministic: `created_at DESC`, then id as tiebreak.
- Properties are loaded for every returned run in one batched query (no
  N+1). Select only what you need — the list endpoint is not meant to carry
  large property sets.

## `runProperties(runId)`

One run's properties, ordered by name.

```graphql
query($runId: ID!) {
  runProperties(runId: $runId) {
    id
    name
    value
  }
}
```

- Unknown `runId` → `[]` (reads tolerate absence; writes don't — see
  [mutations](mutations.md)).
- **Limitation:** the `run` field on `RunProperty` is not populated by this
  query; selecting it errors. Use `run(id:)` if you need the run alongside
  its properties.

## Schema placeholders

The schema also defines `RunTag`, `Blob`, and the `BlobParent` union for
upcoming roadmap items (run tags, blob storage). They are inert: no query or
mutation returns them yet, and they have no resolvers. They are listed here
for schema-reading completeness, not as usable features.
