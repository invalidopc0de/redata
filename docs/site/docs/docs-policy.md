---
sidebar_position: 4
---

# Docs Policy

These docs are a **contract of features that already work**. The rules:

1. **Only document what exists.** A feature may appear here only once it is
   implemented in this repository. Planned, aspirational, or "coming soon"
   features belong in the README roadmap — never here.
2. **Verification is stated, not assumed.** The overview page carries a
   status table. A feature's status rises only with evidence: automated
   tests, a recorded smoke run, or an explicit manual check. If something is
   implemented but not yet verified, it is marked as such — the contract is
   about honest promises, not maximum promises.
3. **Docs ship with the change.** Any commit that changes behavior updates
   the affected docs in the same branch. A behavior change without a docs
   change is incomplete work.
4. **Generated artifacts stay in sync.**
   - Changing `redata-server/graph/schemas/schema.graphqls` → run
     `yarn sync-schema` in `docs/site/` (the raw-schema page is generated from
     the schema; it also regenerates automatically on `yarn start`/`yarn
     build`) **and** `yarn codegen` in `redata-frontend/`. Commit both
     generated outputs.
5. **Broken links fail the build** (`onBrokenLinks: throw`). Docs that
   don't build don't ship.
6. **Examples are runnable.** Every example in the API docs must work
   verbatim against a local instance started as described in
   [Development](development.md).
7. **Remove what stops working.** If a feature regresses or is pulled, its
   docs come out (or move to an explicit "removed/known issues" note) in the
   same change. The contract cuts both ways.
8. **Tested AND documented in the user guide.** A feature is not complete
   until it is verified by the test plan AND covered by the
   [User guide](guide/index.md) — the guide is where a user learns to do the
   thing, and a working feature nobody can find in the docs is not done.
   (Mark Saunders, stream-hierarchy CDR, 2026-12-08.)

## Why a contract?

re:Data is a small, self-hosted service — its users (today: its author)
should be able to trust that anything documented here works today, without
reading the source or the roadmap. Docs that over-promise are worse than
sparse docs: they erode trust in everything else.
