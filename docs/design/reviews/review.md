# Reviews — review register

## The at-risk build (night 2026-12-11→12)

Mark's night direction: build at risk, decisions documented for the
morning report. Four commits atop 409f560, per
`design.md`'s twelve decisions:

| commit | scope |
|--------|-------|
| `124578a` | server: migration 00016, ReviewStore, GraphQL lifecycle + queries, D3 aggregate |
| `69fba3e` | client: create_review / record_check / finish, redata.review_sink, v0.4.0 |
| `450d374` | frontend: /reviews board (D4/D5/D11), Run info Reviews section (D6), nav tab |
| `d5fb1d4` | e2e (8 pins) + scripts/seed_demo_review.py (ran once; live on pf07-flight-v6) |

- **Gates:** go build/vet/test (store integration against the
  documented redata-test-pg); tsc; unit **504/504** (488 + 16); lint at
  the 2-warning baseline; client pytest **105** (90 + 15); full e2e
  **95/95, 0 skipped** (87 + 8), independently re-run by the
  orchestrator at landing.
- **Derived verifications (D2/D3):** `review(id:)` returns
  `verifications { name status firstRecordedAt checks { … } }` with no
  verifications table — the resolver groups check rows (recorded_at →
  verification → check; first appearance IS first-recorded) and derives
  status via the D3 rule in graph/reviews.go, table-tested across every
  branch, precedence chain, and unknown-status rejection.
- **Natural key (D8):** no surrogate id on redata_review_checks;
  identity is UNIQUE (review_id, verification, "check", params,
  recorded_at) — `check` quoted, a Postgres reserved word. params is
  jsonb NOT NULL DEFAULT '{}' so the constraint covers it (NULL params
  would defeat it); jsonb equality is semantic, so key-order-normalized
  retries still collide (integration-pinned). Upsert is
  INSERT … ON CONFLICT DO NOTHING plus read-back (first write wins).
  recordedAt is optional on the wire; absent means the server clock —
  a non-idempotent retry, documented; the adapter always supplies the
  event timestamp.
- **Client (D1):** three plain write methods, zero pyreviewer;
  `redata.review_sink.ReDataSink` behind a guarded ImportError — with
  pyreviewer installed it subclasses the Sink ABC (nominal validation
  passes), without it the class stands alone (verified: `_Sink is
  None`). Dispatch is duck-typed so tests drive the same path with
  synthetic events; a duplicate review_started reuses the existing
  review (adapter-side dedup — createReview has no natural key).
- **Forced choices (all in commit bodies):** params NOT NULL DEFAULT
  '{}' · recordedAt optional · finishReview overwrites an
  already-complete review · wire statuses RUNNING/COMPLETE only
  (pyreviewer's PENDING never crosses) · run populated by query
  resolvers · review times at TsBoundLayout (µs) · JSON-string payloads
  validated as objects · no delete mutation in v1 · client surface is
  the three write methods only · verification selection is local state
  with auto-select · Run info section fetches on mount (D4 polling is
  the board's) · seed review stays RUNNING and exercises four aggregate
  paths (D12's three plus pass).
- **The four open questions stayed open** (design.md): zero-check
  running reviews, the trailing finished window, warning-as-status vs
  badge (the build adds a check-level badge WITHOUT changing D3's
  aggregate — recorded, the question still stands), run-section
  recency.

## Code review (overnight, read-only)

Dispatched against the four commits with the design and pyreviewer's
model.py as contracts; findings register appended on its wake.

Orchestrator independent re-runs at record time: fast gates 504/504,
tsc, client pytest 105, go build/vet clean; full e2e independently re-run
at record time: 95/95 passed.
