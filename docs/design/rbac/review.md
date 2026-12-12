# RBAC redesign — register

> The entries record the rounds as reviewed. The realm export they cite
> (`deploy/keycloak/realm.json`) predates the family IAM migration: the
> merged `marktronics` realm now lives in the design kit's `iam/` stack.

## The v5 round: model + atomic swap + admin surface + snapshot correction: `28dcf14`, `9589827`, `6e41d01`, `9e2ae6c`

The PDR-passed build (Mark, 2026-12-12: the pause's first dispatch after
the micro-round; the AI server's provider had been unreachable during the
pause and was back by dispatch time). The shipped auth slice's scoped
role table is replaced: domain roles with user-or-group members, tags
with owner roles and per-tier grants, union tier semantics, the
capability mapping with run creation in uploader, the authorship axis
kept, untagged objects admin-only writable, the probe running the
enforcement's own resolution.

- **Gates:** unit **575/575** (571 baseline → 568 after RolesPanel's
  removal → 575 with AdminPage's six and Nav's one); tsc; lint at the
  2-warning baseline; go build/vet/test green including the integration
  tests (`REDATA_TEST_POSTGRES_URL`); full e2e **118/118, 0 skipped**
  (116 baseline − 4 old rbac + 3 new rbac + 3 admin) on the rebuilt
  image; client code untouched (pytest 105/105 holds structurally).
- **`28dcf14` (additive model):** the `redata_rbac_*` tables (six), the
  capability-resolution seam, group-claim mirroring at login, and the
  admin API — which landed here rather than in the admin-surface commit
  because the swap commit's e2e fixture needs it (the commit shape
  adjusted; the atomicity constraint held).
- **`9589827` (atomic swap):** every gate resolves through the union
  seam — run creation → uploader; rename/properties/metadata → editor;
  run delete → admin; annotations author-or-admin with admin =
  admin-tier-or-instance-admin; reviews creator-or-admin likewise, and
  the review lifecycle itself gated at the reviewer tier; artifacts'
  authorship axis unchanged (`resolveArtifactCapabilities`); ingest
  upload → uploader. The untagged admin-only rule, the drop migration,
  and every e2e/unit pin flip land in this one commit — the suite is
  never red between commits, the PDR's sequencing condition. RolesPanel
  and the old scoped-role surface (setRole, the roles query, the
  Role/RoleScope types) go with it.
- **`6e41d01` (admin surface):** the /admin page per mockup v5 — Roles
  table (member chips, add-member control fed by the mirrored group
  names), Tags table (owner select + per-tier grant cells), and the
  probe printing the effective capabilities with their grants, running
  the resolvers' own resolution code. The nav tab renders for instance
  admins; the wall's `isAdminPath` rejects /admin for others and fails
  closed. Amended once with e2e fixes (attached-state option waits;
  row-scoped Add buttons — the shared deploy data now carries three
  roles).
- **`9e2ae6c` (snapshot correction):** the child's round had kept
  snapshot capture admin-gated ("conservative choice" against the
  design's explicit "snapshots stay any-authenticated: a snapshot is a
  view-share, not a data write"). The contract outranks the conservatism:
  the gate and its per-run loop are deleted, `requireAdminTier` goes
  with its last caller, and the new pin
  `TestCreatePlotSnapshotIsAnyAuthenticated` proves the gate is gone —
  a subject with no roles, no tags, and no RbacStore wired at all
  captures successfully. **The finding:** the shipped admin capture gate
  had gone unpinned since it landed — no unit or e2e surface asserted
  its reason.
- **Seams (one per check, final state):** `store.ResolveCapabilities`
  (the union resolution; instance-admin resolves to FullAccess
  internally) · `requireCapability` · `requireInstanceAdmin` ·
  `authorizeTagManagement` · `authorizeReviewDeletion` (graph/rbac.go)
  · `authorizeTagApplication` (graph/admin.go) ·
  `resolveArtifactCapabilities` (artifacts) · `authorizeUpload` (ingest)
  · the wall's `isAdminSubject`/`isAdminPath` (auth/wall.go, fails
  closed).
- **Group-claim mirroring:** `auth.Callback` parses `"groups"` apart
  from the core claims (`groupNamesFromClaims`, array-or-string
  tolerant; a misshape cannot break sign-in); `MirrorGroups` REPLACES
  the subject's mirrored names every login (an absent or empty claim
  clears); a mirror failure degrades posture, never blocks sign-in.
  `deploy/keycloak/realm.json` defines no groups, so the mirror lands
  names-only-empty and the realm stays untouched; e2e group pinning
  would need realm groups plus the `oidc-group-membership-mapper`,
  after which /admin's member-add control exercises the path. Group
  grants are pinned at the unit/store level for now.
- **Migration 00022's warning list, verbatim** (from
  `docker compose logs postgres` at apply time):

  ```
  WARNING:  rbac migration: dropping scoped role row — role editor subject f137d1d6-40fe-4247-b5ef-4dd0d9d466e8 scope system scope_id 70bcf485-5ebd-46a6-a249-741254c090d5
  WARNING:  rbac migration: dropping scoped role row — role viewer subject f137d1d6-40fe-4247-b5ef-4dd0d9d466e8 scope system scope_id 75ce57cc-b0c0-439f-a8aa-bc34763cebd2
  ```

  The rows match the pre-drop capture (copilot's editor on rbac-alpha
  and viewer on rbac-beta, both granted e2e-side); pilot's
  instance-admin row survives; all six `redata_rbac_*` tables present;
  zero postgres errors. The untagged admin-only rule covers the gap
  until the grants are re-made deliberately.
- **Reason strings:** the gates now assemble
  `<action> requires the <tier> tier<phrase>` (phrase = ` instance-wide`
  | ` on system "<name>"`). The old "editor/admin role" reasons became
  tier reasons across run creation (uploader), rename/properties
  (editor), run delete, tag creation (reviewer), the review lifecycle
  (reviewer — new gates), artifact upload (uploader), and the
  authorship axes (admin); the instance-admin reasons are unchanged.
  The snapshot row left the table entirely with the gate.
- **Interpretations (the record of what the child flagged and where it
  landed):**
  - **Cumulative tiers over prose — pending Mark's ratification.** The
    confirmed capability table is cumulative (reviewer = viewer + …,
    uploader = viewer + …, editor = uploader + …, admin = editor + …)
    while design.md's prose says "nobody gains upload rights by accident
    of being an editor." The child resolved the tension for the
    confirmed table — the artifact Mark confirmed on 2026-12-12 — and
    the build implements it: union per object, never across scopes. The
    CDR packet carries the ratification.
  - **Review lifecycle gated at the reviewer tier** (CapReviewLifecycle)
    per the confirmed table ("reviewer = viewer + create annotations;
    create, record, finish reviews") — which resolves CR-r1-2's
    "fold into RBAC" branch; the reviews CDR packet says so.
  - **Snapshot capture any-authenticated** per the design's explicit
    statement — corrected in `9e2ae6c` after the round's conservative
    deviation.
  - Authorship axes kept as designed; untagged admin-only as designed;
    bootstrap subject's exemption stands.
- **Pre-existing test bug fixed in passing:**
  `TestReviewDeleteCascadesAndStampsAuthor` (the micro-round's
  integration test) never seeded its author user — it passed on the
  persisted test database and failed on a fresh one; a one-line
  `UpsertAuthUser` in `28dcf14` fixed it.
- **What resisted:** the admin API's commit placement (commit 2's
  fixture needed it — the shape adjusted, atomicity kept); the
  scoped-role surface deletion sweeping setRole/roles query/types with
  the drop migration; row-stack's operation allowlist gaining `Me` (the
  nav's Admin-tab visibility read); admin.spec's native `<select>`
  options being hidden until opened (attached-state waits) and its Add
  buttons needing row scoping once the deploy data carried three roles.

Orchestrator independent re-runs at record time: fast gates 575/575,
tsc, lint at baseline, go build/vet/test clean; full e2e independently
re-run at record time: 118/118 passed.
