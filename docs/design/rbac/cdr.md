# RBAC redesign — CDR packet

Verdict HELD as of 2026-12-12 (built and gate-verified the day the pause
lifted; the verdict waits for Mark's sitting like the other three).

## The commit chain

| commit | scope |
|--------|-------|
| `28dcf14` | additive model: the six `redata_rbac_*` tables, the capability-resolution seam, group-claim mirroring, the admin API |
| `9589827` | atomic swap: every gate through the union seam, the untagged admin-only rule, the drop migration, every pin flip; RolesPanel and the scoped-role surface out |
| `6e41d01` | admin surface: /admin per mockup v5 (roles, tags, probe), the wall's fail-closed /admin gate, the nav tab |
| `9e2ae6c` | snapshot correction: capture any-authenticated per the design's explicit statement; the unpinned shipped admin gate found and removed |

Gate progression: e2e 116 → 118 (−4 old rbac, +3 new rbac, +3 admin);
unit 571 → 575. Every commit's fast gates green; the full e2e run once
against the rebuilt image at the round's end, the PDR's atomic-commit
condition keeping every intermediate boundary green by construction.
The register (`review.md`) carries the migration's warning list
verbatim, the seam inventory, the reason-string table, and the
interpretations.

## For the verdict

1. The slice verdict itself.
2. **Ratify the cumulative-tier reading.** design.md's confirmed
   capability table is cumulative (editor = uploader + rename +
   properties; admin = editor + …) while its prose says "nobody gains
   upload rights by accident of being an editor." The build implements
   the confirmed table: an editor tier DOES carry upload rights, and the
   union is per-object, never across scopes. Veto flips the mapping —
   say the word and the tiers become truly independent bundles (a
   follow-up round rewrites the mapping, the gates, and the pins).
3. **Confirm the review-lifecycle fold-in.** The reviewer tier now gates
   create/record/finish reviews (the confirmed table says so) — this is
   CR-r1-2's "fold into RBAC" branch taken. The reviews packet's
   ratification item is updated to match.
4. **Confirm the snapshot correction.** Capture is any-authenticated per
   design.md; the round's initial conservative deviation is corrected in
   `9e2ae6c`, and the unpinned shipped gate is now pinned (its absence).
5. On pass, REQ-rbac.model/tiers/probe flip to implemented as the ledger
   says, and REQ-auth.roles' noted supersession takes effect (its status
   cell already carries the note from 2026-12-12).

## Held for later slices

- Keycloak admin-API group sync (today: names mirrored from login
  claims); realm groups + the `oidc-group-membership-mapper` so e2e can
  pin group grants through the real IdP.
- Per-object (non-tag) grants; a capability hook per tag.
- Entitlements as a reviewed policy file (export or invert) if review
  cadence ever demands it; the grants' audit story stays deferred.
- Device approval (REQ-auth.rbac's absorbed remainder — no object here
  to approve).
