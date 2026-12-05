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

## Error reference

| Situation | GraphQL error message |
| --- | --- |
| Malformed UUID argument | `invalid <field>: must be a UUID` |
| Empty name (run/system/property) | `... name must not be empty` |
| `createRun` / `setRunProperty` on missing system/run | `system not found` / `run not found` |
| `updateRun` / `deleteRun` on missing run | `run not found` |
| `updateRunProperty` / `deleteRunProperty` on missing property | `property not found` |
| Duplicate system name | `system "<name>" already exists` |
| Any unexpected failure | `internal server error` (cause logged server-side) |
