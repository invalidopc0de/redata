# Channel types (v1) — Critical Design Review

Date: packet drafted overnight 2026-12-11; VERDICT HELD for Mark
Participants: Mark Saunders (approver, morning), main session
(orchestrator), coder subagent (slice + demo), research subagent
(proposal), review subagent (code review round 1)
Design reviewed: proposal.md (Option 2 as recommended); register:
review.md

## Verdict

HELD — Mark reviews in the morning.

## Held conditions and morning decisions

1. The CDR verdict itself, and the PDR questions the proposal leaves
   open: what a bucket MEANS for a non-numeric channel (the duty-cycle
   behavior answers it implicitly — Trino casts boolean to double and
   the series/stats SQL aggregates the cast — but it is not yet a
   confirmed contract); and whether the typed read path becomes a
   program (the proposal defers it). The enum label map's home was a
   PDR question overnight and is now DECIDED by Mark (2026-12-11):
   per-channel metadata, not a run property — implemented in `b287ac1`
   (migration 00012, ingest-contract fallback after the parquet-go
   verdict); what remains open is only that the typed-read-path slice
   must consume the per-channel contract.
2. Sign-off on the proposed requirements capture (REQ-channel-types.
   catalog-type / boolean-ingest / enum-codes, drafted as PROPOSED for
   gap G-1's routing) and its test-plan row.
3. Accept the recorded judgment calls: valueType absent from the
   snapshot payload (replay's inspector shows "—"); the catalog
   backfill skipped (NULL degrades to today's float formatting);
   boolean/enum acceptance pulled into the slice by Mark's
   demo-channel request (the proposal had it decoupled); enums stored
   as int64 codes with the label map as per-channel metadata (Mark's
   2026-12-11 direction supersedes the overnight enum_map run
   property; the swap landed in `b287ac1`).
4. LANDED: commit `734de37` — the client and docs fixes (parse_series
   framing, numpy-bool message, enumerations, demo rewrap, enum_map
   schema comment); see review.md's follow-up section.

## Verification evidence

- Landing: commits 4d017fb (catalog type + boolean ingest), c6f4f0d
  (demo), 4d5de0a (inspector type + e2e). Gates: Go build/vet/unit/
  integration/graph, client pytest 79/79, unit 423/423, tsc, lint
  baseline, e2e +1; the round's full e2e 60/60 after rebuild,
  independently re-run by the orchestrator.
- Live Trino verification against the deployed 484: CAST(boolean AS
  double) works; avg lands on doubles (duty cycle) with no read-path
  change; int64 rounds past 2^53 exactly as documented.
- Demo run pf07-flight-v4: 52 channels, 3.67M rows; veh.state stream
  with bigint enum mode (8 codes, labels via enum_map), boolean
  valve_open (duty cycle proven through the live stack), boolean
  limit_switch, bigint clock_ns past 2^53; config_hash run property.
- Morning swap (2026-12-11, `b287ac1`): the enum label map moves to
  per-channel metadata — migration 00012, ingest.ChannelSpec.Metadata
  riding a file-level redata.channel_metadata KV key (parquet-go
  cannot expose per-column schema metadata; verdict in review.md),
  additive GraphQL field, inspector rendering; demo re-run as
  pf07-flight-v5 (PASS), the enum e2e runs against it; gates at the
  swap: unit 464/464, final e2e 68/68.
- Code review round 1 (subagent, pinned; re-ran every gate it could in
  a clean worktree): no blockers, no majors; zero typed-read creep and
  no varchar storage verified in code; three minors (two client-
  accuracy, one register accuracy — fixed in the register) and three
  nits dispositioned.
- Follow-up client fixes: `734de37`; client pytest 80/80; the round's
  full e2e 65/65 after rebuild with the demo loaded.

## Scope notes for the reviewer

The slice has no approved REQ yet (the capture is proposed, above); the
proposal was the contract and the code conforms to it. channel-types.
spec.ts skips without a loaded demo run — a bare-stack run verifies
nothing here beyond unit tests (recorded for CDR, gap G-3 of that
review).
