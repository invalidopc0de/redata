# Run browser — design proposal

Status: approved (PDR passed 2026-12-09). Direction round answered by Mark
2026-12-09 (chat + four cards). Implementation queued BEFORE the
annotations slice (reordered 2026-12-09); after the row slice closes. Requirements: REQ-runb.*; stories: US-runb.*.

## Context

The runs surface today is a flat list (Home) + a details page
(`/run/:runId`) + a back loop. Mark's discoverability challenge: a
company with 50+ systems (test racks, launch sites, test sites, ground
stations) and 1000s of runs — "how do you make runs discoverable?" His
answer shape, approved via a live mockup: a two-pane browser — left, a
discovery pane (search, saved views, date ranges, property facets,
recents, a group tree); right, run details.

Two facts ground the design:

1. **The scale is a query-surface problem, not a database problem.**
   Run metadata is relational and small — Postgres holds 1000s (even
   100k) of runs with properties in milliseconds. The GraphQL surface
   today is `runs(limit, offset)` — no server-side filtering; the 500
   cap and all filtering are client-side. Layer 1 is the server-side
   faceted query. No Elasticsearch-class infrastructure: the trap is
   over-engineering, not under-indexing.
2. **The grouping axis is SystemGroup** (Mark's concept): recursive
   groups — a location, a type ("Launch Sites") — containing systems
   and/or other groups. One-to-many membership (a system in at most one
   group): clear ownership, which the RBAC slice's per-system roles and
   possible group-tier role inheritance need; the browse tree stays
   unambiguous (each run appears exactly once).

## Approved direction (the record)

- **Mockup (approved as drawn):** the two-pane shell — left: search →
  saved-view chips → date quick-ranges → property facets with
  cross-filtered counts → recent-runs smart list → group tree with
  counts; right: RunInfo lifted whole + a "Found via" provenance block
  whose association links APPLY the shared-property filter. Search-first
  ordering (recents + facets above the tree).
- **Direction-round cards (Mark, 2026-12-09):** (1) group-name
  uniqueness PER-PARENT; (2) the group tree MIGRATION-SEEDED ONLY — no
  management UI in v1; (3) flat GraphQL groups + systems, client
  assembles; (4) YES — groupId subtree-rollup filter on the runs query.
- **Non-carded (orchestrator's calls, flagged for veto — none cast):**
  offset/limit pagination for v1; ILIKE name search; property
  exact-match semantics; client-side cross-filtered facet counts over
  the bounded metadata fetch.

## D1 — Data model

```sql
CREATE TABLE redata_system_groups (
    group_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id  uuid REFERENCES redata_system_groups(group_id),  -- null = root
    name       varchar(255) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (parent_id, name)
);
ALTER TABLE redata_systems ADD COLUMN group_id uuid
    REFERENCES redata_system_groups(group_id) ON DELETE SET NULL;
```

- **Per-parent uniqueness** (card 1). Postgres treats NULLs as distinct
  in unique constraints, so root-level duplicate names would slip
  through `UNIQUE (parent_id, name)` — a partial unique index on
  `parent_id IS NULL` names closes that hole.
- **One-to-many membership**: `systems.group_id` is the whole story —
  no join table. A system with `group_id NULL` sits at the implicit
  root (the backfill for the existing systems).
- **Deletion semantics — orphan, never cascade**: dropping a group sets
  its systems' `group_id` to NULL (the FK's `ON DELETE SET NULL`) and
  promotes its child groups to the dropped group's parent (an
  app-layer step in the same transaction). v1 has no delete path at all
  (card 2) — the semantics are recorded so the deferred management
  slice inherits them.
- **Runs stay attached to systems, never to groups**: single attribution
  chain; group views are rollups over the subtree's systems.
- **Cross-cutting axes escape hatch** (a station that is also in Europe,
  also on the V42 program): system key/value properties surfaced as
  facets — deferred; the tree is one axis by design.

## D2 — GraphQL surface (flat; card 3)

```graphql
type SystemGroup {
  groupId: ID!
  name: String!
  parentId: ID            # null = root
  systemCount: Int!       # subtree rollup
  runCount: Int!          # subtree rollup
}

type System {
  systemId: ID!
  name: String!
  groupId: ID             # null = implicit root
}

type Query {
  groups: [SystemGroup!]!          # flat; the client assembles the tree
  systems: [System!]!              # gains groupId
  runs(
    limit: Int, offset: Int,
    systemId: ID,
    groupId: ID,                   # subtree rollup (card 4)
    name: String,                  # ILIKE substring
    from: String, to: String,      # created_at range
    propertyKey: String, propertyValue: String   # exact match
  ): [Run!]!
}
```

- Counts (`systemCount`/`runCount`) are subtree rollups via a recursive
  CTE (`WITH RECURSIVE` over `parent_id`) — at group-tree scale (tens of
  nodes) one cheap aggregate per query.
- `groupId` filter = the subtree's system ids, IN-filtered — same CTE.
- No group mutations in v1 (card 2): the tree is seeded data. Mutations
  (create/rename/move/delete with the D1 orphan semantics) are a
  deferred follow-on slice.
- Additive wire: existing `runs(limit, offset)` callers (the Python
  client) are untouched; its v1 surface doesn't change.

## D3 — Query & facet strategy (the honest scale story)

- The browser fetches **run metadata** (id, name, system, group,
  created, properties — no telemetry) for the filtered set, bounded by
  a raised metadata cap (design value: 5000 rows ≈ a few hundred KB;
  the existing 500 cap stays for the old surface until it's replaced).
- **Facet counts and tree counts are computed client-side** over the
  fetched set with cross-filter semantics: a facet value's count
  reflects every other active filter (search, range, other properties,
  group) but not its own key's selection. This is what makes "browsing
  become triage" work, and it's trivial at thousands of rows.
- **Truncation is surfaced**: when the filtered set hits the cap, the
  pane shows "showing first N — narrow to see more" (US-runb.find).
  Silent truncation is forbidden — a facet count lying about the whole
  is worse than an honest partial.
- Server-side aggregation (a `runFacets` query) is deferred until scale
  demands it — the named trigger: metadata fetches hitting the cap
  routinely. At 1000s of runs it won't.

## D4 — UI shell & routes (the approved mockup, specified)

- **Routes**: the browser owns `/` (replacing the flat list);
  `/run/:runId` renders the browser with that run selected (deep links
  and snapshot-cited runs keep working — REQ-runb.deeplink). The
  standalone RunInfo page goes away; its content lifts into the pane.
  The Explore jump stays — full-screen Explore is untouched; the
  browser replaces the *runs* surface, not Explore.
- **Left pane, top to bottom** (the approved search-first ordering):
  1. Search input (name + system + property values; live).
  2. Saved-view chips (presets + user-saved; see D6).
  3. Date quick-ranges (all / 7d / 30d segmented).
  4. Active-filter bar (removable chips + Clear all; hidden when empty).
  5. Property facets (collapsible; keys discovered from data; values
     with cross-filtered counts; cap + "more").
  6. Tree (scrollable): recent-runs smart list (top 5,
     filter-respecting), then groups (subtree counts) → systems (counts,
     lazy per-system load on expand) → day groups (Today / Yesterday /
     date) → runs.
- **Right pane**: crumb (group · system), run name, created/status,
  actions (Explore channels, open run deep link, snapshot chip),
  properties table, telemetry summary (streams/channels/size/jobs),
  "Found via" provenance (shared-property association → applies the
  filter; review-doc reference counts).
- **URL state**: every filter piece serializes to query params (the
  runs page's existing URL-driven-filter idiom extends: `q`, `range`,
  `prop` pairs, `group`, `system`, `run`, `view`). Shareable, survives
  refresh; filter tweaks `replaceState`, selection pushes.
- **Type scale — the mockup's density is the look** (Mark, 2026-12-09:
  "I really liked the small size and font in that mockup tree... could
  we use more of that around the UI?"): 11–12px rows, mono run names,
  10px uppercase group headers, tight chips, mono counts. The existing
  surfaces' density pass is recorded as a separate direction (row-plot
  register, "UI density direction") — a future small slice, not folded
  into this one or the row slice's CDR.
- **Narrow screens**: the left pane collapses to a list; selection opens
  the detail full-width with a back control. (Direction-round detail;
  the mockup drew the wide layout.)
- **Accessibility**: native focus rings, tree semantics (the
  ChannelTree precedent), status conveyed by more than color (dot +
  label/tooltip), keyboard navigation of the tree.

## D5 — The seeded tree (card 2: no UI, no CRUD)

- The slice's migration creates the structure (D1) and ships **empty** —
  the real topology (the 50+ systems and their groups) is deploy data:
  a seed migration per deployment or manual SQL, never hardcoded in the
  repo's migration (every company's world differs — the
  REQ-arch.config-agnostic principle).
- System → group assignment lives with the same deploy data.
- Consequence, accepted: adding a group or reassigning a system is a
  migration/SQL operation until a management slice lands. The tree is
  read-only in v1 by decision.

## D6 — Saved views

- A saved view = a named filter combination; the URL is the source of
  truth (D4's params). v1 persistence: localStorage (name → param set).
  Presets (code-defined: "HITL — this month", "Vehicle V42", …) render
  alongside user-saved ones.
- Server-side saved views (shared across users) are a deferred
  follow-on — they'd want the auth slice's identity to mean anything.

## D7 — Rollout & migration

1. Additive goose migration: `redata_system_groups` + `systems.group_id`
   (nullable; backfill NULL = implicit root). No data movement.
2. GraphQL: `groups` query, `systems.groupId`, runs filter inputs —
   additive; existing callers untouched.
3. Frontend: the browser replaces Home's list; RunInfo lifts into the
   pane; `/run/:id` deep link re-points; URL state extends.
4. The old flat list + details-page navigation disappear with the
   browser (the merge IS the point).
- **Risk**: the runs-surface rework touches Home/RunInfo heavily — but
  not the row-plot files (Explore's row stack is untouched); the slice
  sequences after annotations partly to keep frontend lanes separate.

## Amendment A1 — the shared tree scaffold, in-slice (2026-12-10)

Mark directed the shared tree foundation INTO this slice ("maybe we make
it part of this run-browser slice"), after observing that the trees were
re-implemented per surface and diverge. It lands as a bounded fifth
commit in the same dispatch, AFTER the four commits above: the dispatch
finishes its frozen scope first, then extracts.

Shared, once: the a11y scaffold (role/treeitem/group, aria-level,
aria-expanded, the Expand/Collapse button naming idiom), the keyboard
model (roving tabindex over an active-node key; arrows move, ArrowRight
expands, ArrowLeft collapses, Home/End — as ChannelTree implements it),
the lazy-expand contract (a node declares expandable; children arrive on
first expand), and the row shell (indent per level, glyph slot, label
slot, trailing slot, hover/focus rings). Row-shell tokens (row height,
indent, glyph size, focus ring) are defined ONCE by the extraction; the
future density pass adopts them across the app's surfaces.

Per-surface, NOT shared: node kinds and glyphs, selection semantics
(multi-plot vs single-detail-plus-URL), the filter engine (loaded-node
name filter vs facet projection with cross-filter counts), trailing
affordances (subtree counts vs legend values), data assembly (dotted
-label trie vs flat-run client assembly; per-stream vs per-system lazy
fetch), URL state.

Extraction decision rule (measure, do not assume): if the shared surface
is mostly key handling plus roles, a shared hook plus a row-shell
primitive beats a generic Tree component with render props; if the
scaffold plus shell prove genuinely large, a Tree component with per-kind
row renderers wins. The implementer reports the measurement and the
choice.

ChannelTree's rewiring is behavior-preserving: its unit tests and e2e
suites pin it, and the slice's full e2e run (after this commit) is the
safety net for both trees. Any behavior change needed to fit the scaffold
is a stop-and-report, not a silent change.

Outcome (2026-12-10, commit `c18ea7c`): the measurement landed on the
first branch — a `useTreeNav` hook plus TreeRow/TreeGroup/TreeCaret row
primitives and TREE_TOKENS, the shared surface being ~90 lines of
keyboard model plus the caret idiom and the aria set. A Tree component
with per-kind renderers was ruled out: both trees compose nested
role=group + aria-owns row-only treeitems and own their focusable walk.
ChannelTree's rewiring needed zero behavior changes.

## Amendment A2 — implementation-filled gaps (2026-12-10)

Two gaps in the frozen design, filled additively at implementation
(register: `review.md`, dispositions 1-3):

1. D2 gains `snapshotCitations(runId): Int!` — the review-document
   citation count US-runb.inspect requires had no named surface. Additive
   field over a JSONB scan (`CountCitingRun`); no existing caller
   affected.
2. D4's group/system click semantics were unspecified: a row click sets
   the browse scope AND expands (file-browser drill-in), via a pure
   `scopeForest` pruning to the selected branch; the `group`/`system`
   URL params carry the scope.

Also noted: the server's `name`/`propertyKey`/`propertyValue` filters
are implemented and Go-tested per D2 but API-only for the browser —
D3's cross-filter facet model computes q and property selections
client-side over the bounded metadata fetch, because cross-filtered
counts and value-level matching cannot ride a single server query.

## Amendment A3 — discovery-pane scope cuts (live test-drive, 2026-12-10)

Mark test-drove the landed browser and cut two things out of the
discovery pane (register: `review.md`):

1. **Property facets removed for now.** The facet wall (discovered keys
   to value chips with cross-filtered counts) degenerates on the demo
   data: property values are free-text notes ("1 ns cadence
   stamped...", "LFM chirp 20->400 MH..."), so the chips truncate into
   noise. Cross-filtered facets over discovered keys pay off only when
   values are short enums; they are a re-add candidate once deploy data
   shows the value shape warrants, or as their own slice. Kept: search
   (property-value matching included — typed intent stays calm), saved
   views (a preset may still carry property pairs; the active-filter
   bar shows them as removable chips so nothing is invisible), date
   quick-ranges, recents, tree.
2. **The visible "Runs" page heading removed.** It duplicates the nav
   tab and is inconsistent with Explore, which carries its page name as
   an sr-only h1. The browser's page name becomes an sr-only h1 like
   Explore's; the discovery pane keeps its accessible label.

## Amendment A4 — detail-pane cut and the tree hierarchy fix (2026-12-10)

Mark's live test-drive, second round (register: `review.md`):

1. **The "Found via" provenance block is removed** from the detail
   pane — the shared-property association (View them applies the
   filter) and the review-document citation count go with it. Property
   discovery stays where it reads calm: search and saved-view chips.
   The server's `snapshotCitations` field stays in the schema,
   currently unconsumed, reserved for a future review-document
   provenance surface (its only consumer was this block).
2. **The run tree rendered a collapsed visual indent** — a live defect,
   not a preference: day headers, a system's runs, and the Recent
   contents all shared one 16px indent because day sections had no
   indent group of their own, so the pane read as one undifferentiated
   list against the groups -> systems -> day groups -> runs model.
   (The orchestrator's live probe additionally read flat aria-levels
   and carets on every row — both artifacts of probing the wrong node:
   the indent wrapper sits inside the treeitem, and the run's cube icon
   is an svg like the caret. The implementer's diagnosis at HEAD found
   levels, carets, and Recent separation correct, and the indent the
   real defect; the register records the corrected diagnosis.) The fix:
   each day's runs nest in the day's own TreeGroup, so group depth =
   level - 1 at every tier; the indent token step is unchanged (measured
   against ChannelTree's shipped tier). Unit and e2e pin the nesting.

## PDR checklist

- [x] Data model settled (D1) — one-to-many, per-parent uniqueness,
      orphan-not-cascade, runs-on-systems.
- [x] API shape settled (D2) — flat, additive, groupId rollup.
- [x] Scale story honest (D3) — metadata fetch + client-side facets +
      surfaced truncation; no ES; aggregation deferred with a named
      trigger.
- [x] UI shell = the approved mockup, specified incl. routes, URL
      state, density, narrow screens, a11y (D4).
- [x] Seeding = deploy data, no hardcoded topology (D5).
- [x] Verdict: PASSED — Mark, 2026-12-09 (chat: "pass!"). Implementation
      queued after annotations.
