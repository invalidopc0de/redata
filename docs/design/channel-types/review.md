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
Tests added: Go — 3 new test functions (TestDiscoverAcceptsBoolean,
TestTsChannelValueTypeRecorded, TestRunChannelValueTypeWire) plus assertion
pins in the pipeline happy path and the null-wire test (the implementer's
"Go +16" counted assertions, not functions; corrected at code review
round 1); client +2 functions; FE unit +2 (inspector Type row); e2e +1.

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
stream at 10 Hz: `mode` bigint enum (8 codes, 0-7 PAD_HOLD..LANDED; labels via the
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

### Code review, round 1 (subagent reviewer, overnight 2026-12-11)

No blockers, no majors. The reviewer re-ran every gate it could in a
clean detached worktree at `4d5de0a` (Go build/vet/gofmt, Go unit,
store integration against the dedicated test Postgres, client pytest
79/79, vitest 423/423, tsc, eslint on changed files) and verified the
register's judgment calls against code: the series and stats SQL cast
before aggregating (so avg-of-boolean is a duty cycle with no read-path
change), `typesCompatible` is exact-match (bool/numeric drift fails
loud), the snapshot payload genuinely excludes valueType, and there is
zero first-party ValueType use in series/ or stats/ — no typed-read
creep, no varchar storage.

Findings and dispositions:

- CR-1-1 (minor, FIX queued with the client follow-up): the client
  comment and test pin an "old server degrades" mechanism that cannot
  occur — a server predating the field rejects the selection set at
  validation and the client fails loud. Reword to the parse_series
  framing (bundled query; clients and server ship together; the parse
  tolerates a payload without the field) and rename the test to what it
  pins.
- CR-1-2 (minor, FIX queued): the raw build_chunk path rejects numpy
  bool columns (isinstance(np.bool_, bool) is False and np.bool_
  registers with no numbers ABC), contradicting the slice's both-paths
  claim, with a misleading rejection message. The client has no numpy
  dependency, so the fix is documentation plus a precise message (or
  duck-typed bool-ness without the import) — record the constraint.
- CR-1-3 (minor, FIXED in this register): the demo defines 8 mode
  codes, not 7, and the "Go +16" test count did not reconcile with the
  diff (3 new functions + 2 extended). Both corrected above.
- CR-1-4 (nit, FIX queued): the documented value set under-enumerates
  what sqlTypeOf produces (tinyint/smallint; decimal rendering with a
  space). Add to the three enumerations or phrase as "e.g.".
- CR-1-5 (nit, FIX queued): the demo docstring edit merged a 112-char
  wrap in a ~76-char file convention.
- CR-1-6 (nit, disposition-only): the non-pointer ValueType string with
  a ""-sentinel beside Unit's *string is a settled non-decision per
  go-style; the integration test pins empty-to-NULL. Noted, not changed.

Gaps:

- G-1 (routed): the slice shipped with no REQ/US row and no test-plan
  row — the decisions that landed exist only in this register.
  Requirements capture drafted as PROPOSED rows (REQ-channel-types.
  catalog-type / boolean-ingest / enum-codes) plus a test-plan row, for
  Mark's sign-off in the morning; capture is proposed, not approved.
- G-2 (recorded): the enum_map convention (JSON object, stringified
  integer codes to labels, declared by the source) has no documented
  home for consumers — it lives in the demo and this register. A schema
  comment is queued with the client follow-up; the typed-read-path
  slice must consume a documented format.
- G-3 (recorded for CDR): channel-types.spec.ts skips when no demo run
  with recorded types is loaded — a bare-stack run verifies nothing
  here beyond unit tests. Intentional; the 60/60 stands with the demo
  loaded.

Pre-existing, not activated by the slice: the demo docstring drift; the
query.py module docstring's optimistic "server omits" framing; sqlTypeOf's
tinyint/smallint mapping.

### Follow-up client fixes (overnight 2026-12-11)

Commit `734de37` carries the dispositioned client and docs findings:
CR-1-1 (the parse_series framing; the test renamed to what it pins),
CR-1-2 (the precise numpy-bool rejection message naming np.bool_ and
the tolist() conversion, plus the docstring note — no numpy dependency
added, no duck-typing), CR-1-4 (tinyint/smallint and the decimal space
in all three enumerations), CR-1-5 (the demo rewrap), and G-2 (the
enum_map convention documented as a schema comment on RunProperty;
codegen unchanged). Gates: client pytest 80/80, tsc clean, lint at
baseline; the round's full e2e 65/65 after rebuild with the demo loaded.

Orchestrator independent re-run at landing: 65/65 passed.

### Morning direction, 2026-12-11: enum maps are per-channel

Mark: enums should not be stored in the run properties — they are a
property of the source system's encoding, so the label map belongs to
the CHANNEL. The v1 slice shipped it as the `enum_map` run property on
the demo run; the swap lands in the round-2 follow-up dispatch: a
migration adds a metadata column to the channel table, discovery reads
per-column Parquet schema metadata where the Go parquet library exposes
it (fallback: extend the ingest contract's channel spec), the demo
attaches the map per channel and drops the run property, the inspector
renders it, and REQ-channel-types.enum-codes is amended. The run
property mechanism stays for genuinely run-level values (config_hash
stays one).

### The per-channel swap lands (morning 2026-12-11, `b287ac1`)

- Migration 00012 adds a `metadata` jsonb column (not null default
  '{}') to the channel table.
- Parquet verdict (verified against parquet-go v0.33.0): the library
  cannot expose per-column schema metadata — the format's
  SchemaElement has no key-value field and the library has no
  accessor; only file-level KV exists. FALLBACK PATH taken:
  `ingest.ChannelSpec.Metadata` rides a file-level
  `redata.channel_metadata` KV key (source column to metadata object),
  distributed by column at discovery, tolerant of malformed/absent
  declarations.
- The GraphQL channel type gains the additive `metadata` field
  (wire exposes `RunChannel.metadata`, codegen'd); the inspector
  renders it.
- Demo re-run as pf07-flight-v5, RESULT: PASS including the new
  per-channel enum check; the enum e2e runs against it (verified
  running, not skipped). The demo drops the enum_map run property;
  config_hash remains a run property — the mechanism stays for
  genuinely run-level values.
