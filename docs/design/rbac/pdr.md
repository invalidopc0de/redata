# RBAC redesign — CDR/PDR packet

**PASSED** — Mark, 2026-12-12 ("I'm pretty good with that RBAC design
if you want to add it to the queue to start building"). All four
conditions met: the design is his model plus the confirmed tier
semantics; the delegated list stood unvetoed (artifact delete on the
authorship axis, untagged admin-only writes, migration safe-drop,
group-claim mirroring, union semantics); the REQ-rbac.* capture signs
off with it; the sequencing condition (page + enforcement swap +
migration in one round, pins flipping in the same round) is carried
into the dispatch. Build queues behind the offense-anchors round.

## Conditions

1. Mark's pass on `design.md`: the v5 model (Roles table with user or
   Keycloak-group members; Tags table with owner role and per-tier
   grants), the tier union semantics, the confirmed capability mapping
   (run creation in uploader), the authorship axis for annotations and
   artifacts, the untagged admin-only write rule, and the migration's
   safe-drop-with-warning-list.
2. The delegated decisions list in design.md stands unless vetoed.
3. REQ-rbac.* capture signs off with it, and REQ-auth.roles' scoped
   matrix notes its supersession on the same pass.
4. Sequencing: the /admin page, the enforcement swap (behind the named
   seams), and the migration land in one round so the suite is never
   red between commits; the e2e pins flip to union semantics in the
   same round.

## Held for later slices

- Entitlements as a reviewed policy file (export or invert) if review
  cadence ever demands it; grants are UI rows today with an audit story
  deferred.
- A capability hook per tag (a tag gating one capability) if one ever
  earns it.
- Keycloak admin-API group sync (today: names mirrored from claims).
- Per-object (non-tag) grants.
