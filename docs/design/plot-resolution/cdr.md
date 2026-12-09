# Plot Resolution: Pixel-Density Downsampling with a Min/Max Envelope
(plot-resolution) — Critical Design Review

> **Frozen record** (review records survive as of review day; only action
> closures and the verification addendum may be appended). Living design:
> [`design.md`](design.md); frozen PDR: [`pdr.md`](pdr.md); traceability
> matrix: [`docs/test-plan.md`](../../test-plan.md); review register:
> [`review.md`](review.md) (server half rounds 1a–1b, frontend half round
> 2; docs/smoke/e2e half covered by this CDR's cumulative pass — round 3).
> The design's research evidence lives under
> [`research/`](research/).

Date: 2026-12-08 (held; **passed** 2026-12-09)
Participants: Mark Saunders (user), OpenCode agent
Design reviewed: design.md @ `cff414d` (PDR passed 2026-12-08) as realized
on `feature/plot-resolution` — reviewed range `cff414d..446e591` (8 commits,
incl. review-round registers and fixes); branch tip `8ce3b68` adds a
docs-only commit (research evidence tracked under `research/`, register
pre-existing item 3 resolved; no code impact).

## Requirements since the PDR baseline

No requirement or story **text** changed since the PDR passed (2026-12-08).
The PDR's verdict note lifted the wire-compatibility constraint
("okay to change wire types… not released yet"); the slice still ships the
additive fields on design merit (Fork A note). The PDR's ≤1 kHz storage-
quantization observation remains recorded-not-scheduled (design Risks #3).

## Presented

1. **What was built and how it maps to the requirements.** Server-first
   halves, one slice: (a) **ms bucketing** — `BucketMilliseconds`
   (ceil(span/buckets), 1 ms storage-precision floor replacing the 1 s
   floor; the 1..10000 clamp unchanged) and the spike-verified UTC-pinned
   SQL bucket term; (b) **per-bucket min/avg/max envelope** — additive
   `valuesMin`/`valuesMax` on `Series` (nullability mirrors `values`
   exactly; all-or-nothing null contract enforced in `Assemble`), `values`
   stays the AVG centerline; (c) **pixel-derived bucket counts** — the
   plot's measured container width (CSS px, one bucket per pixel column)
   drives every live query; 1200 remains the pre-measurement fallback;
   (d) **dygraphs `customBars` envelope rendering** — band low↔high with
   the avg centerline (null-cell gap contract verified against the
   installed 2.2.2 source; `drawPoints` kept after the live visual pass);
   (e) **hybrid snapshot semantics** — capture freezes the count in
   effect, the seed path replays the stored count, live queries derive.
   US-ts.plot-resolution's acceptance criteria, checked off: true
   amplitude band (✓ live visual pass on the 5 kHz PF07 channel — filled
   ±1.2 g band, not a flat line; review.md) · pixel-derived count, ≥1 ms
   (✓ Vitest derivation + e2e request-capture + bucket-math units) ·
   sub-second Reload resolution (✓ smoke 500 ms grid case + the recorded
   74 ms-window live pass) · capture freezes / seed replays / live derives
   (✓ Vitest D6 hybrid + capture-freeze + e2e differently-sized recipient
   + the five seed-replay pins) · Python client unchanged (✓
   `test_series_ignores_extra_server_fields` + guide note) · empty bucket
   nulls all three (✓ Assemble units + smoke gap contract + handler test).

2. **Traceability matrix:** `docs/test-plan.md` → TEST-ts.plot-resolution;
   every named test exists; no uncovered requirements; no orphans.

3. **Deviations from the approved design:** none behavioral. Three
   record-keeping deltas, absorbed into design.md's "Implementation
   deviations" section (CDR-2): the D5 `hasData` update proved
   unnecessary under the all-or-nothing contract; two plot-link e2e
   count-source assertions were adapted under D1 (the five semantic
   seed-replay pins untouched); the D1 width channel mechanism is a
   ref-getter on the plot handle (risk 2 delegated). Dataflow diagram
   unchanged.

4. **Finalized interface contracts:** the only wire change is the schema
   delta as designed — `Series.valuesMin`/`Series.valuesMax`
   (`[Float]!`, nullable elements); `SeriesInput`, `PlotSnapshot`,
   `PlotSnapshotInput` unchanged. Schema regenerated per policy rule 4
   (`schema.md` matches `schema.graphqls`; frontend codegen drift-free).

5. **Verification evidence (2026-12-08, against the live compose stack):**
   - `go test ./...` (redata-server): all packages pass. Store
     integration tests skipped (32) — `REDATA_TEST_POSTGRES_URL` unset;
     graph + series force-rerun (`-count=1`) green.
   - `bun run lint`: 0 errors (2 pre-existing warnings, `ui/button.tsx`,
     untouched by the slice); `npx tsc -b --force`: clean.
   - `npx vitest run`: 164/164 (12 files), incl. the width-derivation,
     D6-hybrid, capture-freeze, envelope-cell, and no-recreation layers.
   - `pytest tests/unit` (clients/python): 70/70.
   - `python3 scripts/smoke_timeseries.py` vs :8080: ALL E2E CHECKS PASSED
     — exact per-bucket min/avg/max on the known fixture, 500 ms sub-second
     grid, all-or-nothing null gaps, snapshot round-trip + deleted-run
     resistance.
   - `REDATA_E2E_BASE_URL=http://localhost:8080 bun run test:e2e`: 32/32,
     incl. the new pixel-derived request-capture test and the adapted
     plot-link specs.
   - Live visual pass (review.md): 5 kHz envelope band at vehicle scale;
     sub-second Reload (74 ms window → 74 buckets on a 1 ms grid).
   - Accepted gap: Go store integration tests not re-run in this pass
     (env-gated; unchanged by the slice — no store code touched).

6. **Code-review register:** `review.md` — rounds 1a (security, zero
   findings), 1b (0/0/0/2, both nits fixed in `5bfbc58`), 2 (0/0/1/2, all
   fixed in `8b78d33`); gate passed for both code halves. Round 3 (this
   CDR's cumulative pass over `1b87f85..446e591`, the docs/smoke/e2e
   half): 0 blockers, 0 majors, 4 minors + 1 nit (CDR-1…CDR-6 below).
   No deferred majors.

7. **Deliberately left out / deferred:** wheel-zoom auto re-query (Fork D,
   report out-of-slice list); caller-chosen aggregation and RMS/crest
   statistics (later slices); >1 kHz storage-precision work (PDR Q3:
   recorded, not scheduled); DPR-scaled server-side buckets (Fork E:
   CSS-px sizing, the dominant surveyed pattern). All acceptable as-is.

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | CDR-1: record the docs/smoke/e2e half's review (this CDR pass as round 3) in `review.md`. | closed — round-3 row + gate line; register frozen at it |
| 2 | CDR-2: add the Implementation-deviations section to `design.md` (three deltas, all record-keeping). | closed — section added |
| 3 | CDR-3/CDR-4: close-out docs drift — `docs/architecture.md` + site architecture series row, and the docs-site status-table row. | closed — both series rows + status row updated |
| 4 | CDR-5: the guide's wide-zoom-band sentence D5 promised ("the guide will say so"). | closed — sentence added to the band paragraph |
| 5 | CDR-6: `plotWidth !== 1200` guard in the e2e request-capture test (nit). | closed — guard added |

## Outcome

Reviewer recommendation: **Pass with actions** — no blocker or major
finding; the six actions (CDR-1…CDR-6) closed 2026-12-08 in the CDR
close-out commit, before sign-off. Status flips at sign-off: design INDEX
row approved → implemented; REQ-ts.plot-resolution approved → implemented;
US-ts.plot-resolution status updated; `review.md` frozen at the round-3
gate (done).

**Verdict:** **Approved** (2026-12-09, Mark Saunders — sign-off in chat:
"sounds good, you can merge"). The slice meets its design and requirements;
review and verification are complete (register: [`review.md`](review.md);
frozen evidence: addendum below). Statuses flipped at sign-off: design INDEX
row, REQ-ts.plot-resolution, and US-ts.plot-resolution → implemented;
`review.md` frozen at the round-3 gate. Post-review work that does **not**
reopen the verdict: the 1 Gsps stress-run evidence
([`research/rf-1gsps-stress-run.md`](research/rf-1gsps-stress-run.md)), the
sats-generator realism fix (`328e386`), and the Trino OOM hardening
(`fix/stack-resilience` #1–#4). One finding from the stress run is carried
forward, registered there and not a condition of this verdict: catalog
`tsMin`/`tsMax` truncate to the second (sub-second runs report zero-width
bounds) — a precision-slice item for µs-precision catalog bounds.

## Actions

| # | Action | Owner | Status | Closed |
| - | ------ | ----- | ------ | ------ |
| 1 | Record round 3 (cumulative docs/smoke/e2e pass) + gate line in `review.md`; freeze the register. | agent | closed | 2026-12-08 (close-out commit) |
| 2 | Add "Implementation deviations" to `design.md` (D5 hasData no-op; D6 e2e count-source adaptations; D1 ref-getter mechanism). | agent | closed | 2026-12-08 (close-out commit) |
| 3 | Update `docs/architecture.md` + `docs/site/docs/architecture.md` series rows (plot-resolution ownership; envelope/pixel-derived counts). | agent | closed | 2026-12-08 (close-out commit) |
| 4 | Add the plot-resolution row to the docs-site "What works today" status table. | agent | closed | 2026-12-08 (close-out commit) |
| 5 | Add the wide-zoom-band sentence to `exploring-and-plotting.md` (D5's promise). | agent | closed | 2026-12-08 (close-out commit) |
| 6 | (Nit, optional) `expect(plotWidth).not.toBe(1200)` guard in the e2e request-capture test. | agent | closed | 2026-12-08 (close-out commit) |

## Verification addendum (filled in during Phase 7)

The CDR-day run above (2026-12-08) is the verification outcome: every
suite green against the live compose stack (Go unit, lint, tsc, Vitest
164/164, client pytest 70/70, smoke, e2e 32/32, live visual pass). The
accepted gap — Go store integration tests env-gated and not re-run — is
unchanged by the slice (no store code touched). Frozen at sign-off.
