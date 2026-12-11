# RBAC redesign — design (PDR form, drafted 2026-12-12)

The model Mark specified (mockup `mockups/admin-v5.html`, approved in
shape) plus the tier semantics he confirmed the same day ("I like those
suggestions, and I think run creation should be in uploader"). The
shipped auth slice's scoped role table is what this redesign replaces.

## The model

- **Roles table.** Human-relevant roles (avionics-engineer, operator,
  avi-test-engineer, …). Members are users or Keycloak groups; group
  *membership* lives in Keycloak where the org manages it — re:Data
  mirrors group *names* seen in login claims (a names-only table) and
  stores only role attachments.
- **Tags table.** Each tag names one **owner role** (who may apply it)
  and grants roles to **tiers**. Tags are applied to runs and systems by
  users with the owner permission (or an instance admin), from the
  object's own page — not from the admin page.
- **Tier grants.** Per tag, roles are granted to tiers: viewer,
  reviewer, uploader, editor, admin.
- **Inheritance.** A group's tags reach its systems; a system's tags
  reach its runs (the hierarchy the run-browser model already has).
- **Untagged objects.** Read via the wall; **writes admin-only** —
  explicit, safe, and it nudges teams to tag instead of grandfathering
  writes (approved).

## Tier semantics (the part that needs writing down)

- **Tiers are independent capability bundles, not a ladder.** Upload is
  not a prerequisite of editing; reviewing is not a prerequisite of
  uploading. A role's effective permission on an object is the **union**
  of every tier it holds on that object's tags. Nobody gains upload
  rights by accident of being an editor, and nobody "fixes" the model
  into a hierarchy without noticing the PDR said otherwise.
- **The capability mapping** (confirmed 2026-12-12):

| tier | capabilities |
|------|--------------|
| viewer | read runs, systems, channels, series, reviews; download artifacts |
| reviewer | viewer + create annotations; create, record, finish reviews |
| uploader | viewer + push/upload telemetry ingest; upload artifacts; **create runs** (Mark: ingest lineage starts at upload) |
| editor | uploader + rename runs; run properties create/update/delete; run metadata |
| admin | editor + delete runs; manage tag grants; delete annotations anywhere |

- **Authorship is a separate axis, not a tier.** Annotation
  update/delete stays author-or-admin (the shipped REQ-ann.manage
  amendment); artifact delete is uploader-of-that-artifact-or-admin —
  the authorship idiom, kept consistent across both objects (delegated
  decision, veto-able).
- **Snapshots** stay any-authenticated: a snapshot is a view-share, not
  a data write. Personal state (favorites, saved views, hidden presets)
  needs no tier at all.
- **Instance-admin bootstrap** stays as shipped (`REDATA_ADMIN_EMAIL`,
  first-admin seed): the only global identity that edits the tables.

## Enforcement

Resolvers resolve: the user's roles (direct attachments + groups from
the login claims) → the object's tags (inherited) → tier grants → the
union of capabilities. One named seam per check, the way
`resolveArtifactRole` already is for artifacts, so the swap is surgical.
The **probe** on /admin runs the same resolution and prints its grants —
what an admin sees is literally what enforcement does, not a second
opinion about it.

## /admin page

Mockup v5's shape, saved: Roles table (members as user and group chips,
add-member control), Tags table (owner select + per-tier grant cells),
probe. The nav tab renders for instance admins only; everyone else's
wall rejects /admin.

## Migration

- Instance-scoped admin rows stay: instance-admin role membership.
- Group- and system-scoped role rows have no tag to hang on at
  migration time. Delegated decision (veto-able): **safe drop with a
  loud warning list** — the rows are removed and printed into the
  migration output and this register, and the untagged admin-only rule
  covers the gap until the grants are re-made deliberately. The
  alternative (auto-seeding a tag per scoped row) re-creates the
  inheritance complexity we just cut, and invents classifications
  nobody chose.
- The "editor cannot write another system's run" e2e pins flip to the
  union semantics in the same round.

## What this replaces

REQ-auth.roles' scoped matrix (its status line notes the supersession
on pass). REQ-auth.rbac's planned richer model (global vs system tiers,
device-approval routing) is absorbed minus device approval, which has no
object here to approve.

## Delegated decisions (veto-able)

- Artifact delete on the authorship axis (uploader-of-that-artifact or
  admin), not a tier grant.
- Untagged objects: read via the wall, writes admin-only.
- Migration: safe drop with a loud warning list, not auto-seeded tags.
- Group names mirrored from login claims; no Keycloak admin-API sync.
- Tier union semantics and the capability table above.
