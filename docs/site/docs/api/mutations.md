---
sidebar_position: 3
---

# Mutations

All mutations below are implemented and verified (see the
[overview](../index.md) status table). Error semantics and the generic
`internal server error` behavior are described on the
[conventions page](index.md).

All examples use the JSON body form:

```bash
curl -s http://localhost:8080/query \
  -H 'Content-Type: application/json' \
  -d '{"query": "...", "variables": {...}}'
```

## `createSystem`

```graphql
mutation($name: String!) {
  createSystem(input: {name: $name}) { id name }
}
```

- `name` is trimmed; empty/whitespace-only → error
  `system name must not be empty`.
- Duplicate name (unique per system) → error `system "<name>" already
  exists`.
- There is no update/delete for systems in this version.

## `createRun`

```graphql
mutation($input: NewRun!) {
  createRun(input: $input) {
    id
    name
    system { id name }
    createdAt
  }
}
# variables: {"input": {"name": "hot fire #7", "systemId": "<system-uuid>"}}
```

- `name` is trimmed; empty → error `run name must not be empty`.
- `systemId` is **optional**. Omit it (or pass `null`) for a run without a
  system. Unknown id → error `system not found`; malformed → `invalid
  systemId: must be a UUID`.
- The system association is immutable afterwards.
- A new run's `properties` is always `[]`.

## `updateRun`

Renames a run and bumps `updatedAt`.

```graphql
mutation($input: UpdateRun!) {
  updateRun(input: {id: "<run-uuid>", name: "hot fire #7 (rerun)"}) { id name }
}
```

- Unknown id → error `run not found`. Empty name → validation error.
- Only the name can change; `createdAt`, `system`, and properties are
  untouched.

## `deleteRun`

```graphql
mutation($id: ID!) {
  deleteRun(id: $id)
}
```

- Returns `true` on success; unknown id → error `run not found`.
- **Cascades**: the run's properties are deleted with it (enforced by the
  database). There is no undo and no soft-delete in this version.

## `setRunProperty`

Upserts a key/value property on a run — the workhorse for run metadata.

```graphql
mutation($input: NewRunProperty!) {
  setRunProperty(input: $input) { id name value }
}
# variables: {"input": {"runId": "<run-uuid>", "name": "thrust", "value": "12k lbf"}}
```

- **Upsert on `(runId, name)`**: if the run already has a property with
  that (trimmed) name, its value is updated in place and the **same
  property id** is returned; otherwise a new property is created. Setting
  the same key twice never duplicates or errors.
- Unknown `runId` → error `run not found`. Empty name → validation error.
- `value` may be any non-null string, including the empty string.

## `updateRunProperty`

Changes only the **value** of an existing property.

```graphql
mutation($input: UpdateRunProperty!) {
  updateRunProperty(input: {id: "<property-uuid>", value: "13k lbf"}) { id name value }
}
```

- Unknown id → error `property not found`.
- The property **name** cannot be changed through this mutation; to "rename"
  a property, `setRunProperty` the new name and `deleteRunProperty` the old
  one.

## `deleteRunProperty`

```graphql
mutation($id: ID!) {
  deleteRunProperty(id: $id)
}
```

- Returns `true` on success; unknown id → error `property not found`.

## `createPlotSnapshot`

Captures a plot definition: resolves the channel ids, freezes their catalog
rows (labels, units, run identity), and stores everything under a fresh short
code. The lakehouse is **never** queried at capture — capture is fast and
works even when the lakehouse is down. This is the only snapshot mutation:
snapshots are fully immutable (no rename, no update, no delete).

```graphql
mutation($input: PlotSnapshotInput!) {
  createPlotSnapshot(input: $input) { code }
}
# variables: {"input": {"channelIds": ["<channel-uuid>"], "from": "2026-12-05T00:13:00.000000Z", "to": "2026-12-05T00:13:08.000000Z", "buckets": 4, "zoomFrom": "2026-12-05T00:13:02.000000Z", "zoomTo": "2026-12-05T00:13:06.000000Z"}}
```

- `channelIds` are the plotted channels **in plot order**: 1–20 of them (the
  `series` query's own cap — a snapshot that could never be replayed could
  never be created). Empty → `channelIds must not be empty`; more than 20 →
  `too many channels: at most 20 per snapshot`; malformed → `invalid
  channelIds[0]: must be a UUID` (the index is reported); unknown →
  `channel not found: <id>, ...` — every missing id is named, and **nothing
  is stored** on any validation failure.
- `from`/`to` are the **queried** range (RFC 3339 UTC) — identical for the
  capturing user and the snapshot; `from` must be strictly before `to`.
- `buckets` is optional: default `1200`, clamped `1..10000` by the series
  rules. The **clamped** value is what gets stored, so the open-time re-query
  replays the captured resolution exactly.
- `zoomFrom`/`zoomTo` carry the visible zoom window when the user was zoomed
  — **both or neither** (`zoomFrom and zoomTo must be set together or both
  omitted`); when both, they must be ordered and lie inside the queried
  range. Absent on the wire when unzoomed.
- The response carries the fresh `code` (10 characters, unambiguous
  alphabet) — that is all the UI needs; opening the link re-fetches the full
  definition via `plotSnapshot(code)`. There is no `name` on a snapshot:
  naming was removed, and capturing from a snapshot-seeded session creates a
  **new** snapshot under a new code — branching, never editing.

## Error reference

| Situation | GraphQL error message |
| --- | --- |
| Malformed UUID argument | `invalid <field>: must be a UUID` |
| Empty name (run/system/property) | `... name must not be empty` |
| `createRun` / `setRunProperty` on missing system/run | `system not found` / `run not found` |
| `updateRun` / `deleteRun` on missing run | `run not found` |
| `updateRunProperty` / `deleteRunProperty` on missing property | `property not found` |
| `createPlotSnapshot` on missing channel ids | `channel not found: <id>, ...` |
| Duplicate system name | `system "<name>" already exists` |
| Any unexpected failure | `internal server error` (cause logged server-side) |
