# Channel types — review register (v1 slice)

## Slice landing (overnight 2026-12-10/11)

Commits `4d017fb` (catalog value types + boolean ingest), `c6f4f0d`
(demo state word), `4d5de0a` (inspector type + e2e). Scope per
`proposal.md` Option 2, scoped to what ingest accepts: the Iceberg /
Parquet column type is recorded in the Postgres catalog at registration
(additive migration 00011), exposed as an additive nullable GraphQL
field, and the float64 read path and wire are retained unchanged.
Boolean ingest acceptance was pulled INTO this slice by Mark's
demo-channel request (the proposal had it decoupled); enums are stored
as int64 codes with the label map as a run property.

Gates at landing: Go build/vet/unit/integration/graph green, gofmt;
client pytest 79/79; unit 423/423; app tsc clean; lint at the
2-warning baseline; e2e +1; the round's final full e2e 60/60 after
docker rebuild, independently re-run by the orchestrator at landing.
Tests added: Go +16 (boolean discovery acceptance, type recorded at
registration, type on the wire, pipeline pins), client +2 functions,
FE unit +2 (inspector Type row), e2e +1.

Trino verdict (live-verified against the deployed 484):
`CAST(boolean AS double)` works (true -> 1.0); raw `avg(boolean)`
errors, but the series and stats SQL already wrap columns in
`cast(<col> AS double)` (series.go:205-209, sample.go:58), so a boolean
bucket's average is a duty cycle — no CASE WHEN and no read-path SQL
change needed. `CAST(9007199254740993 AS double)` ->
9007199254740992.0 confirms the int64 rounding past 2^53 the proposal
documents. Also settled: the orchestrator's earlier REST probe failure
("mismatched input '{'") was a malformed body — `/v1/statement` takes
raw SQL text, not JSON.

Demo run: `pf07-flight-v4` (id 307e393c-21c0-49c1-87fc-c1e803f8e3e6,
system pathfinder) — 52 channels, 3,672,600 rows, new `veh.state`
stream at 10 Hz: `mode` bigint enum (7 codes; labels via the
`enum_map` run property), `valve_open` boolean (duty 1.00 burn / 0.00
pad, proven through the live stack), `limit_switch` boolean, `clock_ns`
bigint epoch nanoseconds past 2^53 (queries non-null); `config_hash`
run property = sha256 of the demo's config DB.

Deviations and judgment calls: `valueType` deliberately absent from the
snapshot payload (the proposal does not scope it there; replay's
inspector shows "—"); the proposal's optional catalog backfill skipped
(NULL degrades to today's float formatting); pre-existing demo
docstring drift ("impact ~T+9.4 min / apogee ~44 km" vs the simulation)
left untouched.

## Open

- Code review gate: dispatched, pinned to the three commits.
- PDR questions for Mark remain open: what a bucket MEANS for a
  non-numeric channel (the duty-cycle behavior answers it implicitly
  but is not yet a confirmed contract), the enum label map as a run
  property (convention, not contract), and the typed-read-path program
  the proposal defers.
- Typed read path and UI value formatting (bool on/off, enum labels):
  follow-up slice.
