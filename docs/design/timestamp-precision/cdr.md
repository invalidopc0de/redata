# Timestamp Precision — µs End-to-End, Channel Stats, and the Nanosecond Path (timestamp-precision) — Critical Design Review

> **Record** (drafted 2026-12-09; review outcomes and decisions are appended
> on review day — the record survives as of that day). Living design:
> [`design.md`](design.md); decision form + staging verification: commit
> `44fee04`; spike evidence:
> [`research/Timestamp precision spike.md`](research/Timestamp%20precision%20spike.md);
> traceability matrix: [`docs/test-plan.md`](../../test-plan.md) (REQ-ts.channel-stats,
> REQ-data.us-precision rows).

Date: *(pending — to be filled at review)*
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ `f03b6b4` (PDR approved as written, Mark,
2026-12-09) as realized on `feature/timestamp-precision` (9 commits, base
`4f217e7` on develop)

## Requirements since the PDR baseline

No requirement or story **text** changed since the PDR passed (2026-12-09,
"approved as written"). One implementation deviation was recorded during the
build — **D1: legacy `timestamp(3)` run tables PRESERVE µs on new ingests**
(probe-verified, better than the design assumed; full record in design.md's
"Implementation deviations" appendix). Phase 2 (nanoseconds, D10) is
deliberately untouched by this slice: shape locked (C1 dual — µs `ts` floor +
reserved `ts_ns` BIGINT ticks; v3 native as the final migration), its own
slice after this one ships.

## Presented

*(draft — to be walked with Mark at the CDR)*

1. **What was built and how it maps to the requirements.**

   - **REQ-data.us-precision** (µs end-to-end, additive-only):
     - *Ingest*: the client converts datetimes to exact integer epoch µs
       (`to_epoch_us`, timedelta integer arithmetic — the float epoch-seconds
       path lands on a ~238 ns grid and carries representation noise) and
       writes `pa.timestamp("us")` Parquet; the server's staging declaration
       and run-table DDL become `timestamp(6)`, locked step with
       `hive.timestamp-precision=MICROSECONDS` in the Trino staging catalog
       (commit `7dcf778`; the pair fails loud in both directions — verified
       in the spike and re-verified live during this slice's deploy).
     - *Query wire*: `Series.timestampsUs` — the same bucket axis as exact
       integer epoch microseconds; the epoch-seconds `timestamps` field is
       unchanged (commit `93d0415`). Float carries integers < 2⁵³ exactly
       (to year 2255); the two fields never disagree.
     - *Bucketing*: `BucketMicroseconds` floors at 1 µs; the bucket
       expression extends the verified ms pattern by the same scale (×10⁶),
       worst-case boundary error ~0.244 µs — below the 0.5 µs flip
       threshold; the grid anchors on integer epoch microseconds.
     - *Catalog bounds*: `tsMin`/`tsMax` (channels and snapshot channels)
       render at stored precision — fixed six fractional digits
       (`store.TsBoundLayout`); the parse side still accepts any
       fraction-less string, so older payloads keep parsing (commit
       `d33dfe8`). Plot-snapshot replay boundaries deliberately keep the
       millisecond echo (they are re-query parameters; the frontend sends
       ms-precision strings and the echo stays byte-identical).
     - *Client*: `Series.timestamps_us` (None when the server predates the
       field — graceful degradation), `to_pandas()` builds its UTC `ts`
       column from the exact axis when present (commit `737a87e`).
   - **REQ-ts.channel-stats** (sampled catalog statistics):
     - `internal/stats` computes, per channel, from a bounded sample (8
       evenly-spaced windows × up to 10k rows): the inverse mean inter-sample
       interval (`sampleRateHz`), the interval distribution's mean and
       standard deviation (ddof=1, within-window only — a window seam never
       injects a spurious gap), and quantization-step detection (top-64
       mode-bin candidates by support, winner by explain-score; null for
       continuous/noisy values, <16 unique levels, or score < 0.9).
     - Computed **lazily on the first read after a data change** and cached
       in the catalog row under the key (row count, ts max): a repeat read
       is free, a re-ingest that moves either invalidates. Concurrent readers
       coalesce (singleflight). Null means *not computed or unsupported* —
       never a guess (single sample → no deltas; no time range → nothing;
       metadata-only server → nulls, not failures).
     - Surface: four additive nullable `RunChannel` fields resolved through
       gqlgen's field-level resolver binding (commit `d33dfe8`).
   - **Docs**: test-plan rows moved to implemented checks; docs site (series
     wire, runChannels stats, timestamps convention, architecture, guides,
     status table) and `docs/design/INDEX.md` updated; `schema.md`
     regenerated (commit `f03b6b4`).

2. **Verification** — every gate green on HEAD, evidence in the addendum
   below: Go unit + store integration (real Postgres, migration 00007),
   client pytest 77/77, frontend e2e 32/32, campaign-scale stress benchmark
   PASS, and a live synthetic verification of the exact things the
   requirements name (µs ingest exactness through the real pipeline, stats
   on a 1 kHz channel and a known-step comb, `timestampsUs` exactness,
   sub-millisecond buckets).

3. **Judgment calls recorded for the record** (none deviates from the
   approved design):
   - **D1 deviation** (design.md appendix): legacy run tables preserve µs on
     new ingests — Iceberg v2 timestamp storage is µs-native and the
     implicit INSERT coercion preserves (an explicit cast is what rounds).
     Flagged for the CDR per the review plan. Risk note recorded: if a
     future engine rounds instead, the degradation is the old ms-floor
     behavior, not corruption.
   - **gqlgen mechanics** (v0.17.64): no type-level `resolver:` binding key
     exists, and a `model:` binding pointing at the auto-generated model
     package is circular (gqlgen unlinks `models_gen.go` before resolving
     bindings) — so the stats fields bind field-level (`resolver: true`),
     which generates a `RunChannelResolver` interface for exactly those
     fields; every other RunChannel field stays model-backed. The resolver
     implementations live in `schema.resolvers.go` (gqlgen's stub-merge
     convention); the shared helper lives in `graph/stats.go` because gqlgen
     quarantines helpers defined in the resolvers file.
   - **Wire shape of `timestampsUs`**: it rides GraphQL `Float`; gqlgen's
     Float encoding may render large integers in exponent notation
     (`1.796817601e+15`). A JSON number's notation is not its value: every
     JSON parser yields the same exact float64 for integers < 2⁵³, and the
     client normalizes with `int()`. No precision is carried by the format.
   - **Deploy operations note**: a running Trino does not pick up
     `hive.timestamp-precision` changes without a restart (or catalog
     reload). During this slice's deploy the first ingest against the
     not-yet-restarted engine failed loud — "Incorrect timestamp precision
     for timestamp(6); the configured precision is MILLISECONDS" — the
     lockstep enforced by the engine itself, exactly as designed. Operators
     changing the property must restart Trino in the same change.

## Review register (Phase 5)

*(to be filled — subagent review findings CR-1-*, dispositions, and the
gate outcome)*

## Decisions (CDR form)

*(pending — Mark Saunders)*

## Actions

*(pending)*

## Verification addendum

All results below are from 2026-12-09 on the feature branch HEAD, against
the live dev stack (compose: redata server + Trino 484 + Postgres 14 +
SeaweedFS) unless noted.

### Automated gates

| Gate | Command | Result |
| ---- | ------- | ------ |
| Go unit | `cd redata-server && go test ./...` | green (all packages) |
| Go vet + gofmt | `go vet ./...`; `gofmt -l` (non-vendor) | clean |
| Store integration (real Postgres) | `REDATA_TEST_POSTGRES_URL='postgres://redata:redata@localhost:55432/redata_test?sslmode=disable' go test ./internal/store/ -count=1` | green, including `TestTsChannelUpdateStats` (migration 00007 applied cleanly: seven nullable columns + Down) |
| Client unit | `clients/python/.venv/bin/python -m pytest tests/unit -q` | 77/77 passed |
| Frontend e2e | `cd redata-frontend && REDATA_E2E_BASE_URL=http://localhost:8080 bun run test:e2e` | 32/32 passed (48.4s) |
| Stress benchmark | `clients/python/.venv/bin/python clients/python/benchmarks/stress_test.py --url http://localhost:8080` | PASS — 50 streams × 20 channels (1000 channels), 50k rows / 1M values, all jobs COMPLETE, row counts exact, dedup re-upload verified (182.1s settle) |
| Docs site build | `cd docs/site && yarn build` | success (broken-links throw) |
| Frontend codegen | `cd redata-frontend && bun run codegen` | no-op, as expected (no operation selects the new fields yet) |

### Live synthetic verification (the requirements' named behaviors)

A 2000-row chunk through the real client → upload → Trino → Iceberg →
GraphQL path, stamped on a grid anchored at a `.123456`-second offset:

- **µs ingest exactness**: catalog `tsMin` renders
  `2026-12-09T12:00:00.123456Z` and `tsMax`
  `2026-12-09T12:00:02.122456Z` on both channels — the microsecond
  fraction survived client conversion, the staging read, the Iceberg v2
  table, and the catalog round trip, rendered at the D6 six-digit layout.
- **Stats, 1 kHz channel** (exact 1000 µs intervals): `sampleRateHz` =
  1000, `deltaMeanNs` = 1000000.0, `deltaStddevNs` = 0,
  `quantizationStep` = null (continuous values — no comb, correctly not a
  guess).
- **Stats, known-step comb** (32 levels at 0.03125): `quantizationStep` =
  0.03125 exactly.
- **Cache**: a second read returns identical values (cache-key hit; no
  recompute).
- **`timestampsUs` + sub-ms buckets**: a 4 ms window at 8 buckets returns
  a 9-point grid, 500 µs wide, anchored on integer microseconds
  (`…1796817601000000` stepping by exactly 500), `timestampsUs` all exact
  integers agreeing with `timestamps × 10⁶` within 1, and 4/9 buckets
  populated (1 kHz data on 500 µs buckets — alternating, as it must be).
- The verification run was deleted afterward (stack left clean).

### Deploy (lockstep, observed)

`docker compose up -d --build redata` (new server image; migration 00007
applied at startup — the seven columns confirmed on the live catalog), then
`docker compose restart trino` to load `hive.timestamp-precision=MICROSECONDS`
(the running engine had the old property). Before the restart, an ingest
attempt failed loud with the engine's precision-mismatch error — the DDL ↔
connector lockstep enforced by Trino itself, in the field.
