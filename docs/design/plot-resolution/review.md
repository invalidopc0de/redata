# Plot Resolution — Code Review Register

Feature branch: `feature/plot-resolution` (base `cff414d`) — reviewed
commit-by-commit; see Rounds
Reviewer: `aptnet-ai/qwen4-35b-a3b` subagents (fresh context; ai-srv)
Reviewed against: design.md @ `cff414d` (PDR passed 2026-12-08),
`docs/requirements.md` (REQ-ts.plot-resolution), `docs/test-plan.md`
(TEST-ts.plot-resolution)

## Rounds

| Round | Date | Diff | New findings (B/M/m/N) | Open at round end |
| ----- | ---- | ---- | ---------------------- | ----------------- |
| 1a — security (SR) | 2026-12-08 | `cff414d..c897366` | 0/0/0/0 (0 critical/high/medium/low/info) | — |
| 1b — code (CR) | 2026-12-08 | `cff414d..c897366` | 0/0/0/2 | 0 — both nits fixed in `5bfbc58` |
| 2 — code (CR) | 2026-12-08 | `bb074b3..616b397` | 0/0/1/2 | 0 — all three fixed in `8b78d33` |
| 3 — CDR (cumulative) | 2026-12-08 | `1b87f85..446e591` | 0/0/5/1 | 0 — CDR-1…CDR-6 closed; see `cdr.md` |

## Findings

| ID | Round | Severity | Location | Finding | Refs | Disposition | Status |
| -- | ----- | -------- | -------- | ------- | ---- | ----------- | ------ |
| — | 1a | — | — | No findings — the security pass returned zero findings at every severity (see the Security pass record below for the traced dataflow and the verified controls). | REQ-ts.plot-resolution; design.md D2–D4 | n/a | n/a |
| CR-1-1 | 1b | nit | `internal/series/series.go:282-295` | The all-present-or-all-null trust was asserted in a comment but not enforced: a mixed row (min present, avg null) would emit a wire response violating the documented "null in all arrays" contract. Unreachable from the current SQL shape — drift-protection gap, in a package whose style surfaces query/grid disagreements loudly. | design.md D3 null semantics | fixed in `5bfbc58` — enforced in `Assemble` (mixed row errors), pinned by `TestAssembleRejectsMixedNullRow` | closed |
| CR-1-2 | 1b | nit | `internal/series/series_test.go:297-338` | `TestAssembleEnvelopeInvariant`'s `min <= avg <= max` check can never fail independently (the synthetic triples are ordered by construction) — the test name overclaimed the pin; the equality check is the real one (column placement), and the ordering invariant is a property of SQL's aggregates over live data. | TEST-ts.plot-resolution | fixed in `5bfbc58` — doc comment + check re-commented as belt-and-braces; the live pin (smoke envelope case) is on the later-half checklist below | closed |
| CR-2-1 | 2 | minor | `redata-frontend/src/components/TimeseriesPlot.test.tsx` (`resizeTo`), no-recreation test | The "resize redraws without recreating" test fired the observer callback OUTSIDE `act()` and asserted synchronously — a regression putting width in the graph-creation effect's deps would schedule the re-render on the Scheduler, the assertion would run pre-flush, and the test would pass with the regression live. The no-recreation pin was the sole behavioral guard for a constraint with round-6 defect history. | design D1; checklist cat. 7; react-best-practices 5.15 | fixed in `8b78d33` — the shared idiom fires the callback inside `act()`, flushing the update before assertions | closed |
| CR-2-2 | 2 | nit | `redata-frontend/src/pages/Explore.tsx:388-389` (comment) | "The committed triple below records whichever count was used" overstates above the server's `MaxBuckets` clamp: the triple records the REQUESTED (pre-clamp) count. No fidelity loss — `ClampBuckets` is deterministic and shared with capture, so replay re-clamps identically — only the comment was imprecise. | design D1 + risk 5 | fixed in `8b78d33` — comment notes the clamp and the deterministic re-clamp | closed |
| CR-2-3 | 2 | nit | `TimeseriesPlot.test.tsx` + `Explore.test.tsx` | The drivable-ResizeObserver idiom (~25 lines) was duplicated verbatim across both suites — a fix (e.g. CR-2-1's `act()` hardening) must be applied twice and can silently diverge. | checklist cat. 4 (DRY) | fixed in `8b78d33` — extracted to `redata-frontend/src/test-utils/resizeObserver.ts` | closed |

## Security pass record (round 1a, 2026-12-08, commit `c897366`)

WSTG-grounded `security-review` pass (detection-only, static, white-box);
review unit = the commit PLUS the full series-query path it modifies.
**Zero findings.**

- **Dataflow traced end to end:** GraphQL series args (channelIds UUID
  strings, from/to RFC3339 strings, buckets int) → `parseID`/`parseTime`
  (typed parses, `graph/convert.go:39,50`) → `series.Service.Query`
  validation + clamps BEFORE any SQL (`internal/series/series.go:122-134`)
  → `BuildSQL` interpolation sites, every one a re-rendered typed value:
  `uuidLiteral` (canonical hex+dashes), `%d` server-computed `bucketMs`,
  `quoteIdent` (catalog-derived column — ingest-time `[a-z0-9_]`
  allowlist + quote-doubling), config catalog/namespace, fixed-layout
  timestamp literals. **No request-derived raw text reaches the SQL.**
- **Controls verified (Pass):** WSTG-v42-INJT-02 (SQL injection),
  INJT-11 (second-order/incubated), ERRH-01 (client-visible errors are
  constants + canonical UUIDs; Trino/store/Assemble errors — which can echo
  query text — are logged server-side and replaced with generic messages),
  BUSL-01 (clamps fail-closed before SQL), APIT-03 (valuesMin/valuesMax are
  statistics over the exact samples `values` already exposes).
- **N/A by recorded posture:** ATHN/ATHZ/SESS/IDNT, APIT-02/04/05 — the
  server is unauthenticated in v1 (REQ-security.no-auth,
  `docs/requirements.md:126`; production deployment barred until the auth
  slice, :219). CONF/CRYP/CLNT/WASM/INFO-leak — no deploy/config/crypto/
  frontend/wasm changes in the diff.
- **Candidates examined and rejected** (severity honesty, both directions):
  grid densification (1112 points at the default 10 s span vs 10 before —
  bounded by the unchanged clamps; the feature's stated purpose);
  sub-µs literal truncation gap (the Iceberg time column is `timestamp(3)`
  and the anchor ≤ the truncated literal — no stored row can land outside
  the grid under the storage contract; a future test if precision ever
  changes); `BucketMilliseconds` divide-by-zero (`buckets ≤ 0` unreachable
  — clamped, no other callers); the `channel not found` existence oracle
  (pre-existing message; meaningless without auth).
- **Pre-existing items recorded (out of the unit, not gated — auth-slice
  bucket unless noted):** no GraphQL depth/complexity/rate limits on the
  unauthenticated endpoint (the diff modestly amplifies this existing
  bounded cost); unbounded Trino client connection pool; GraphQL GET
  transport logs queries (incl. channel UUIDs); the 503-style message
  discloses config key names; the channel-not-found oracle (becomes an
  ATHZ-04 item with auth); ingest-path DDL construction (outside the unit —
  the series path consumes its output safely per INJT-11 above).

## Round 2 security judgment (frontend half, commit `616b397`)

A separate WSTG pass was deliberately NOT run for the frontend commit:
the diff parses no untrusted input (every value it renders is
server-validated), and touches no auth/file/crypto surface — rendering
is canvas (dygraphs) + React-escaped text. The CLNT lens folded into
the code reviewer's security category instead. The reviewer's scan
found no new sinks: no `dangerouslySetInnerHTML` anywhere in `src/`,
readouts are React-escaped numbers behind a `Number.isFinite` guard,
and envelope values are trusted-server numbers feeding canvas. The
recorded judgment stands.

## Pre-existing

Recorded under the Security pass record above — outside the gate.

From the code round (1b), also outside the gate (the diff neither touches
nor activates them; re-verified against the pre-diff code where noted):

1. **Unbounded query span** — `Service.Query` validates no maximum span;
   beyond `time.Duration`'s ~292-year range `time.Time.Sub` clamps, so the
   grid can return ~34× the requested bucket count (bounded, worst legal
   input). The old second-based code behaves identically under the same
   scenario — neither worsened nor activated by this diff.
2. **NaN pass-through** — a NaN in a double channel's data reaches the wire
   via min/avg/max, where JSON float marshaling rejects it. Pre-existing
   class (`avg` could already produce it); whether ingest admits NaN is
   unverified.
3. **Untracked design inputs** — `reports/` and `research_notes/` are cited
   by the design doc as evidence but were untracked. Resolved 2026-12-08
   (Mark): moved under `docs/design/plot-resolution/research/` and
   committed; the design doc's citations now point there.

## Later-half checklist (round 1b sequencing notes — all discharged)

- [x] The smoke envelope case carries the **live-data** min ≤ avg ≤ max
  invariant — and more: exact per-bucket min/max on the known fixture
  (thrust ramp 60k..60k+59, temp 20..29), the all-or-nothing null contract
  per bucket, and a sub-second grid case (2 s span / 4 buckets → 500 ms
  buckets). `values`' exact-avg assertions keep passing untouched.
- [x] The Python client's "ignores extra server fields" acceptance
  criterion has its check: `test_series_ignores_extra_server_fields`
  (`clients/python/tests/unit/test_query.py`) — a payload row carrying
  valuesMin/valuesMax parses identically; the python-client guide now
  says the client exposes the avg centerline only.
- [x] The `SeriesInput` schema comment's present-tense pixel-derived
  default is now consistent (the frontend half landed); policy rule 4
  ran: `yarn sync-schema` regenerated `schema.md` (it had drifted — the
  server half changed the schema without regenerating) and `bun run
  codegen` confirmed the generated frontend artifact is drift-free.

## Live visual pass (2026-12-08, Docker image with both halves)

Against the live stack (:8080) with the pf07-flight demo run's 5 kHz
`eng.vib` turbine_axial channel (the acceptance target):

- **Vehicle scale (~600 s window):** the channel draws a filled
  min/avg/max band — ±1.2 g through the burn, flat zero outside — not
  the flat line the old avg-only path showed. No console errors.
- **Sub-second reload (D7):** wheel-zoomed to a 0.074 s window inside
  the burn and clicked "Reload at this range". The captured request
  carried from/to spanning 74 ms and `buckets=838` — the measured
  canvas width (D1). The response returned 74 buckets on a 1 ms grid
  (span/buckets ≈ 0.09 ms clamps up to the 1 ms floor), every bucket
  non-null, `valuesMin`/`valuesMax` parallel to `values`. The old
  second-based code would return 1 point for this window.
- **D5 risk 1 (`drawPoints` legibility): RESOLVED — keep `drawPoints`.**
  At 74 buckets / 838 px the dots read as sample markers on the avg
  centerline and the band edges stay clean; at the ~1200-bucket
  vehicle scale they do not obtrude. No `fillAlpha`/fill change needed:
  the customBars band fill reads correctly as-is.

## Gate

- [x] All blockers fixed (or user-approved deferrals recorded) — none found
- [x] All majors fixed, or deferred with rationale presented at CDR — none found
- [x] All minors/nits dispositioned — CR-1-1, CR-1-2 fixed in `5bfbc58`;
  CR-2-1, CR-2-2, CR-2-3 fixed in `8b78d33`
- Escalated to user: none

**Gate passed:** 2026-12-08 (rounds 1a+1b; commit `c897366` + fixes
`5bfbc58`) — the server half is clear. Round 2 gate passed 2026-12-08
(commit `616b397` + fixes `8b78d33`) — the frontend half is clear.

**Round 3 gate passed:** 2026-12-08 — the CDR's cumulative pass over the
docs/smoke/e2e half (`1b87f85..446e591`): 0 blockers, 0 majors, 5 minors +
1 nit (CDR-1…CDR-6, recorded and dispositioned in `cdr.md`); all actions
closed before sign-off. The register is frozen at this gate.
