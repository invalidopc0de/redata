# Auth — CDR/PDR packet

**PASSED** — Mark, 2026-12-11 ("pass!"). All four conditions met: the
card decisions are in design.md; the delegated list stood unvetoed; the
REQ-auth.* capture signs off with it (and the REQ-ann.manage amendment
with it); the sequencing condition (wall + e2e auth fixture in one
commit) is carried into commit 1's dispatch.

## Conditions

1. Mark's pass on `design.md`, including the four product decisions
   from his cards (full login wall; server-issued API tokens; per-user
   state server-side with a fresh start; group-tier roles in this
   slice) — those are his, recorded there.
2. The delegated decisions list in `design.md` stands unless vetoed:
   public docs behind the wall; server-side session rows; sha256
   tokens without scopes; the viewer/editor/admin matrix; the jsonb
   state row; env-seeded admin with a first-login dev fallback; the
   Keycloak pin and realm file (verified at implementation).
3. The proposed REQ-auth.* capture signs off, and the proposed
   amendment to REQ-ann.manage (tag management becomes
   author-or-admin) is accepted with it.
4. Sequencing condition: the wall and the e2e auth fixture land in the
   same commit, so the suite is never red between commits.

## Held for later slices

- Standalone user-administration page (users appear by logging in;
  v1 manages roles only).
- Token scopes and per-token permission narrowing.
- Per-feature state tables if the jsonb bundle outgrows itself.
- Provider swap mechanics beyond "identity only lives in Keycloak".
