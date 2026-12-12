# Reviews — CDR packet

Verdict HELD as of 2026-12-12 (paused before verdict, by Mark's
decision to wrap the day's work).

## The commit chain

| commit | scope |
|--------|-------|
| `124578a` `69fba3e` `450d374` `d5fb1d4` | at-risk build: server model, client + sink adapter, board, e2e + seed |
| `66a975a` | fix round: auto-select, poll guard, aggregate rendering pins |
| `47a781f` | two-pane board redesign (amendment A1, mockup-approved) |
| `8bd6650` `08f2985` `724d0f2` `13ff7c6` `3189b94` | offense anchors (A2 + density addendum), defects, seed, e2e |
| `5e971fd` `9413a18` `5987430` `2e16b68` | A3 follow-up: inspector offenses, resolver fix, contrast fix |
| `8d74182` | A4 board: every review listed, sorted, filtered, capped, unified density, title removed; `runningReviews` retired (migration 00019) |
| `b2d4fdf` | A5 delete: `created_by` + creator-or-admin gate (migration 00020), cascade, confirm dialog in the Run info row controls |
| `1b0e06e` | version endpoint: authenticated `GET /api/v1/version`, build-stamped via linker flags, dev fallback via startup git lookup |

Gate progression across the chain: e2e 69 → 73 → 77 → 81 → 84 → 87 →
95 → 96 → 102 → 106 → 110 → 116, every step independently re-run by the
orchestrator; unit 479 → 571. The register (`review.md`) carries each
round's evidence and resisted list.

## For the verdict

1. The slice verdict itself.
2. The open board questions the mockups left: **Q1** zero-check running
   reviews in column 1 (A4 now lists them with "no checks recorded
   yet" — should they appear at all?); **Q3** warning as verification
   status vs badge (D3 stands; check-level badge added — confirm or
   invert). **Q2 and Q4 are resolved by direction**: A4 lists every
   review (no trailing window) and the Run info section lists all of a
   run's reviews.
3. **CR-r1-2** (no role gate on the review mutations) — resolved by
   direction: the RBAC slice folded review gating into the role model
   (`9589827`) — create/record/finish reviews require the reviewer tier,
   per the confirmed capability mapping, and the A5 delete gate kept its
   authorship axis (creator-or-admin-tier). The "no gate in v1"
   ratification is moot; confirm the fold or veto it in the RBAC verdict.
4. On pass, the REQ-review.* and REQ-plot-tpl-adjacent statuses flip as
   the ledger says; A5's deletion audit (tombstone) stays deferred.

## Held for later slices

- Deletion audit / tombstone for reviews (A5).
- Offense auto-discrete for low-cardinality integers.
- Log rows and their drawing model (row-types slice).
- Cross-run snapshot-of-review links.
