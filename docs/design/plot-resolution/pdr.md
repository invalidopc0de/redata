# Plot Resolution — Preliminary Design Review

Date: 2026-12-08
Participants: Mark Saunders (user), OpenCode agent
Design reviewed: design.md @ `4b7a9e3`

## Requirements baseline presented

- Story: US-ts.plot-resolution (`docs/user-stories.md`)
- Requirements: REQ-ts.plot-resolution (added by this slice), interacting
  REQ-ts.plot-query, REQ-ts.plot-link, REQ-api.graphql-snapshots,
  REQ-data.ms-precision (`docs/requirements.md`)
- Changes requested during this review: none to the requirement texts; one
  constraint lifted by the verdict note (wire compatibility — Questions
  #4). The baseline is otherwise unchanged.

## Presented

- Problem and constraints: the plot path downsamples to whole-second AVG
  buckets with a fixed 1200-bucket default — high-rate channels plot flat,
  zoom cannot resolve below 1 Hz, and the bucket count ignores the
  display. Mark's constraints (2026-12-08): downsample by the window's
  pixel density; don't alias with the pixels; don't pull data the plot
  literally can't show.
- Approach and key tradeoffs: pixel-derived bucket count for live queries;
  millisecond bucketing (the 1 s floor becomes the 1 ms
  storage-precision floor); per-bucket min/avg/max envelope as additive
  `valuesMin`/`valuesMax`; dygraphs `customBars` envelope rendering;
  hybrid snapshot semantics; "Reload at this range" sub-second resolution.
  Detail in design.md (D1–D8; forks A–F).
- Dataflow diagram: design.md → "Data flow" (d2, CLI-validated)
- Interface contracts: design.md → "Interface contracts" — the only wire
  change is two additive nullable-float fields on `Series`
- Draft test plan: `docs/test-plan.md` → TEST-ts.plot-resolution (Go unit;
  resolver/handler; Vitest width→buckets + seed-path + cell shape; e2e
  request-capture + live visual pass; smoke envelope case); spike evidence
  recorded in the matrix row
- Risks, spikes, and learnings: design.md → "Risks and open questions" +
  "Spike — Trino ms-bucket verification (2026-12-08, live)": the riskiest
  unknown (fractional-second `to_unixtime`, the ms bucket expression,
  envelope-vs-AVG on real 5 kHz data) was retired live on the compose
  stack before the design froze.

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | REQ-api.graphql-snapshots says "no new series wire types" — do additive fields on the existing `Series` type comply? | **Mooted by the verdict note** (Questions #4): wire changes are permitted pre-release. The additive shape stands on design merit regardless (the avg centerline keeps slow channels honest; the Python `values` surface and the smoke's exact-avg assertions stay meaningful; min ≤ avg ≤ max is a testable invariant). |
| 2 | Hybrid snapshot semantics — replay reproduces the captured bucket *count* (citation fidelity), not the capturer's pixel density on the recipient's window. OK? | **Accepted** (PDR pass includes D6; no objection raised). |
| 3 | >1 kHz storage quantization: at 5000 Hz the 0.2 ms sample interval sits below the 1 ms storage precision (REQ-data.ms-precision's "≤1 kHz" rationale predates the demo); the envelope preserves values, not intra-ms timing. Schedule storage-precision work? | **Recorded, not scheduled** — a separate future question (design doc Risks #3). |
| 4 | Verdict note (Mark, 2026-12-08): "It's okay to change wire types right now - we haven't released yet so there are not backward compatibility issues." | **Standing constraint lifted**: interfaces and schemas may change until the first tagged release — consistent with the 2026-12-08 no-retro-fix posture. This slice still chooses the additive fields on design merit; the latitude is recorded for future slices (design doc Fork A note). |

## Actions

None — clean pass. Implementation begins on `feature/plot-resolution`
with per-commit code review.

## Verdict

**Pass — proceed to implementation** (Mark Saunders, 2026-12-08, via the
decision form; verdict note recorded under Questions #4).
