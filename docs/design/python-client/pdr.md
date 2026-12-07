# Python Reference Client & Message-Level Dedup (python-client) — Preliminary Design Review

> **Frozen record** (review records survive as of review day; only action
> closures may be appended). Living design: [`design.md`](design.md); current
> IDs: [`docs/requirements.md`](../../requirements.md).

Date: 2026-12-07
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ 2026-12-07 — round-2 final state, commit
`056decc` (phase-2 draft `fe21771`; round-1 revision `4a91d93`; round-2
revisions `a6a249c`, `056decc`)

## Requirements baseline presented

- Stories: US-ts.client-push, US-ts.client-upload, US-ts.client-query,
  US-ts.redundant-upload (from [`docs/user-stories.md`](../../user-stories.md))
- Requirements: REQ-ts.python-client, REQ-ts.message-dedup (from
  [`docs/requirements.md`](../../requirements.md)); dependencies:
  REQ-ts.idempotent-chunk, REQ-ts.ingest-paths, REQ-api.upload,
  REQ-ts.async-job, REQ-ts.plot-query, REQ-auth.enforcement
- Changes requested during this review: the scope widened **during** the
  review — round 1 added caller-supplied source message ids with
  message-level server dedup (path B; beyond the original client-only
  scope), round 2 refined the dedup key to per-stream `(stream_id, msg_id)`
  with the system-scoped label convention and settled the slice shape (one
  slice). All feedback was applied to the stories, requirements, test plan,
  and design before the passing presentation; the reviewed design reflects
  the final state.

## Presented

- Approach and key tradeoffs: one slice, two halves, server-first commits —
  (1) **server message-level dedup:** reserved `msg_id` + `stream_id`
  Parquet columns (exact names, string values), MERGE-based dedup load path
  (first-writer-wins per stream; NULL msg always ingested), intra-chunk
  duplicate + contract-violation pre-checks (fail loud), per-run ingest
  serialization, `deduplicatedRows` job observability (migration 00005 +
  GraphQL field), ALTER-based adoption on existing run tables; (2) **Python
  reference client `redata`** (sync-only): live-push sessions with blocking
  backpressure + fixed per-chunk `chunk_id` retries, recorded-file +
  DataFrame upload with a `wait()` job helper, GraphQL-hiding query API,
  session-level stream label, auth-provider hook seam against the still-open
  server. Decisions D1–D16: design.md → "Proposed design".
- Dataflow diagram: design.md → "Data flow" (`dataflow.svg`, d2-validated)
- Interface contracts: design.md → "Interface contracts"
- Draft test plan: [`docs/test-plan.md`](../../test-plan.md) — rows
  REQ-ts.message-dedup + REQ-ts.python-client (Go unit + store/handler +
  live-stack integration; pytest unit with mocked HTTP + env-gated
  integration)
- Risks, spikes, and learnings: design.md → "Spikes and unknowns" —
  mechanism spikes run live against the pinned stack (Trino 484 + Iceberg v2
  + SeaweedFS, 2026-12-07, scratch schema, dropped afterwards): MERGE dedup +
  first-writer-wins + NULL semantics verified; two-column ON verified
  (per-stream key — same msg under different streams both insert);
  intra-chunk dups slip MERGE (→ pre-check required); concurrent MERGE
  commit conflicts detected by Iceberg (→ per-run serialization required);
  `ALTER TABLE ADD COLUMN` works (closes the timeseries design's unverified
  evolution item); catalog default is format v2 (no migration needed).
  Remaining unknowns are implementation-time checks (Go driver
  RowsAffected, pyarrow msg_id write).

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | Round 1: the client should allow caller-supplied unique message ids from the telemetry source; redundant uploaders receive at different rates — "the messages being dedupped is the important part" | Path B adopted: message-level server dedup, not chunk-level (chunk-level rejected — umbilical-vs-RF chunk boundaries do not align); scope widened beyond client-only; new REQ-ts.message-dedup + US-ts.redundant-upload; mechanism spike-verified the same day (D11–D16) |
| 2 | Round 1: the d2 dataflow graphs do not render in VS Code | Render-and-embed chosen (option a): d2 CLI renders the SVG, embedded above the canonical collapsed d2 source; applied to plot-link (develop `b48fc5b`) and this doc |
| 3 | Round 2: message ids are unique **per stream**, not globally — "A single stream transmitter may keep a counter for example" | Dedup key = `(stream_id, msg_id)` pair; second reserved column `stream_id` (string; `''` = single implicit stream); the client binds the label at session level (session = proto-stream); two-column MERGE spike-verified same day |
| 4 | Round 2: "using an uint64 would be fine rather than a string" if more performant | Analysis keeps string: Parquet dictionary/delta encoding keeps counter-case storage compact; MERGE cost is scan-dominated either way; string is redundancy-forgiving (int `42` ≡ `"42"` across uploaders) and covers UUID/hex id spaces; the column type is semi-permanent (fixed at the first msg_id ingest) — favor the universal type (D11) |
| 5 | Round-2 clarification: a stream is not a transport — "a flight computer might have an IMU data stream, an IMU health stream, a GPS data stream, a motor control command stream" | `stream_id` names the *logical* data stream (REQ-stream.model: channels sharing sample timestamps, one source, one rate), not a delivery path; umbilical/RF share one label (key is transport-agnostic); one session = one stream; contract: a file with msg_id carries stream_id; non-NULL msg_id ⇒ non-NULL stream_id (pre-check fails loud) |
| 6 | Round-2 clarification 2: "streams are typically unique per system" — two flight computers → `fc1.imu_data`, `fc2.imu_data` | Label convention `<device>.<stream>`; runs inherit the namespace through their system association; the same label across runs of a system = the same logical stream (identity — feeds phase-3 cross-run correlation); dedup scope stays per run table (a re-run legitimately repeats counters); the convention is guidance, not enforced (labels are opaque to the server) |
| 7 | Round 2: one slice or split (server dedup → client)? | **One slice**, server-first commits — dedup verified against the live stack before the client builds on it; per-commit review cadence (design.md → "Scope & slice shape") |
| 8 | Round-2 decision items: per-run serialization (D14), fail-loud pre-checks (D13), reserved names + string type (D11), `deduplicatedRows` in v1 (D15) | All confirmed at the verdict ("I think we're good", 2026-12-07) |

## Outcome

**Pass** — Mark Saunders' verdict (2026-12-07): "I think we're good. You've
passed PDR." Implementation proceeds on `feature/python-client` with
per-commit code review (Phase 5), server-first per the one-slice decision;
no "pass with actions" follow-ups were attached (decisions D13/D14/D11/D15
confirmed at the verdict).
