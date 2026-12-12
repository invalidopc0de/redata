# Run browser — Critical Design Review

Date: packet drafted overnight 2026-12-11; VERDICT HELD for Mark
Participants: Mark Saunders (approver, morning), main session
(orchestrator), coder subagents (slice + fix round), two review
subagents (code review round 1, UI review round 1)
Design reviewed: design.md @ amendments A1-A4; register: review.md

## Verdict

HELD — Mark reviews in the morning.

## Held conditions and morning decisions

1. The CDR verdict itself (pass / pass-with-conditions / rework).
2. Accept the deferred dispositions: UR-1-7 (sub-pixel union-lens cue,
   deferred with rationale — the shared lens is the approved contract);
   the CR-11 repo-wide decision-date comment sweep (candidate, policy-vs-
   convention tension); G5 (group-row drill-in click untested — D5 ships
   an empty tree); the e2e-hygiene observation (zero-run e2e systems
   clutter the tree; journeys should clean up).
3. The amendments A1-A4 themselves (in-slice scaffold extraction,
   implementation-filled gaps, the facet-wall and heading cuts, the
   Found-via cut) — each recorded with Mark's direction where it has
   one.
4. UR-1-1's residual uncertainty: the fix is hardening (the zero-row
   re-query path), the symptom never reproduced for the bisect, and the
   regression test is a guard that passes both before and after. If the
   blank-lane symptom recurs in test-drive, that path is the suspect.

## Verification evidence

- Slice landing: commits 4c36b6a … 23c8081 (server, shell, facets,
  journeys) + c18ea7c (scaffold) + the round 8f65810 … 53fda93 (cuts,
  navigator batch, tiers, navbar, dialog-pause fix). Gates per commit;
  full e2e 55/55 after rebuild.
- Fix round: 3e1dd58, f6094b5, a6a38b0, 80e2a53, 9f50adb, 7eff998 —
  every CR and UR finding dispositioned FIX landed; final e2e 63/63.
- Orchestrator independent re-runs at each landing: fast gates
  (400/400, tsc, lint baseline) and full e2e (55/55 at the round, 60/60
  and 63/63 at the later landings).
- Code review round 1 (subagent, pinned): no blockers, no majors; 15
  minors/nits dispositioned — all FIX items landed in the fix round.
- UI review round 1 (subagent, live app): 0 blockers, 2 majors (both
  fixed: UR-1-1 hardening, UR-1-2 focus ring), 3 minors fixed, 2 nits
  split; 31 screenshots opened before claims; zero console errors across
  eleven sessions.

## Scope notes for the reviewer

The slice shipped through four amendments; the original frozen design
(facets with cross-filtered counts, the Found-via block, the visible
page heading) was cut by Mark's live test-drive and the cuts are
approved. The group tree ships empty by design (D5), so group rendering
is covered by Go integration and unit tests, not e2e.
