# Annotations — Critical Design Review

Date: packet drafted overnight 2026-12-11; VERDICT HELD for Mark
Participants: Mark Saunders (approver, morning), main session
(orchestrator), coder subagent (slice), review subagent (code review
round 1)
Design reviewed: design.md @ the delegated PDR decisions; register:
review.md

## Verdict

HELD — Mark reviews in the morning.

## Held conditions and morning decisions

1. The CDR verdict itself.
2. The five delegated PDR decisions (design.md "Orchestrator decisions
   (delegated, overnight 2026-12-10)"): embedded set = ALL the run's
   tags at capture; tag-mode placement toggle; insertion-order metadata
   with no reorder control; last-write-wins concurrent edits; cluster
   badge for dense anchors. Any veto reworks bounded, per decision.
3. The CDR-recorded gaps: G2 (annotations(runId) unbounded — is that
   intended for v1, given phase-2 growth?), G3 (no cross-viewer
   propagation — feeds refetch on local mutation or remount; sibling of
   the LWW limitation), G4 (placement is pointer-only; WCAG 2.1.1
   consideration, not a stated-requirement violation).
4. LANDED: the follow-up fix round — commit `03151ff` (amended once
   with the popover pointer-events bug the new coverage caught); see
   review.md's follow-up round section. The CR-ann-1 major and the
   minors are fixed; what remains for the morning is the verdict
   itself.

## Verification evidence

- Landing: commits 0e8506c (server), 8f8224a (snapshot embed + replay
  freeze), 78429dc (UI). Gates at landing: Go unit+integration, unit
  421/421, tsc, lint baseline, annotations e2e 4/4; the round's full
  e2e 60/60 after rebuild, independently re-run by the orchestrator.
- Code review round 1 (subagent, pinned to the three commits): one
  major (CR-ann-1, delete flow zero UI coverage), seven minors, two
  nits, five gaps — all four register resolutions verified sound and
  all five delegated decisions verified conformed.
- The four spec errors found and resolved in code are recorded in
  review.md (KeyValueInput split; Tags keyed on tree-selection run;
  replay read-only for tags; migration numbering).
- Follow-up fix round: `03151ff` (amended once with the popover
  pointer-events bug the new coverage caught); gates unit 450/450, tsc,
  lint baseline; the round's full e2e 65/65 after rebuild (delete +
  popover journeys).

## Scope notes for the reviewer

The Python client's tag methods are correctly out (D7 fast-follow);
this slice delivers the contract only. The schema doc was synced after
the slice widened its drift (CR-ann-4), and the test-plan row was
retro-filled (gap G1) — the same retro-fill the run-browser row needed.
