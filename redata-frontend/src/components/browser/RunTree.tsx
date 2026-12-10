import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CubeIcon, FolderIcon, WarningOctagonIcon } from '@phosphor-icons/react';
import { useQuery } from 'urql';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { METADATA_FETCH_LIMIT, metadataRunsQuery } from '@/api/operations';
import { fetchTruncated } from '@/lib/browserState';
import type { MatchableRun } from '@/lib/runMatch';
import {
  groupRunsByDay,
  type GroupNode,
  type SystemNode,
} from '@/lib/treeModel';
import { cn } from '@/lib/utils';
import { TreeGroup, TreeRow } from '@/components/tree/scaffold';
import { TREE_TOKENS } from '@/components/tree/tokens';
import { useTreeNav, type TreeFocusEntry } from '@/components/tree/useTreeNav';

/**
 * The discovery tree (run-browser D4): recent-runs smart list, then groups
 * (server subtree counts) → systems (live counts, lazy per-system run load
 * on expand) → day groups (Today / Yesterday / date) → runs. It rides the
 * shared tree scaffold (Amendment A1) for the keyboard model, the row
 * shell, and the caret idiom; what stays here is the run-browser's own
 * data assembly, the drill-in scope, the lazy per-system fetch, and the
 * filter projection.
 *
 * Row sourcing has two modes:
 * - browsing (no search/property filter): a system's runs lazy-load on
 *   expand — one query per expansion, never a full-tree dump (US-runb.tree);
 * - filtering: rows come from the page's bounded metadata fetch, matched
 *   client-side, and matching systems force-expand so search narrows the
 *   tree live (US-runb.find).
 */

export interface RunTreeProps {
  roots: GroupNode[];
  ungrouped: SystemNode[];
  /** The filter-respecting fetched set, keyed by system (filtering mode). */
  runsBySystem: Map<string, MatchableRun[]>;
  /** The recent-runs smart list (top 5 by created, filter-respecting). */
  recent: MatchableRun[];
  /** True when a search or property filter is active. */
  filtering: boolean;
  /** The drilled-in scope (D4's group/system params): clicking a group or
   * system row sets it, scoping the tree to that branch. */
  selectedGroup: string;
  selectedSystem: string;
  onSelectGroup: (groupId: string) => void;
  onSelectSystem: (systemId: string) => void;
  /** Inclusive created bound for the lazy per-system fetches. */
  fromIso?: string;
  /** Bumped when a run is created/renamed/deleted elsewhere: it keys the
   * lazy per-system fetches so an open branch refetches (the page's own
   * bounded-fetch refetch never touches them). */
  metaRev: number;
  /** Current day for the Today/Yesterday labels (injectable for tests). */
  now: Date;
  selectedRunId: string;
  onSelectRun: (runId: string) => void;
  expanded: Record<string, boolean>;
  onToggleExpand: (key: string) => void;
  /** Offered in the filtered-empty state ("no runs match → Clear
   * filters", US-runb.find). Omitted → the notice is text-only. */
  onClearFilters?: () => void;
}

/** A focusable node: the scaffold's four fields plus the run payload the
 * activate handler reads. */
interface RunFocusEntry extends TreeFocusEntry {
  /** Set for run leaves — activating one selects it. */
  runId?: string;
}

/** A count chip: mono, tight (the mockup's density). Run-browser trailing
 * affordance — not shared (the channel tree trails a remove button). Its
 * id joins the row's accessible name (with the sr-only unit), so the
 * chip's visible text stays part of the name — axe's
 * label-content-name-mismatch compares the row's concatenated text
 * against the name, and the accname join puts a space between the label
 * and the chip: the leading space keeps the two in agreement (it collapses
 * out of the rendered line box, so the chip's visual position is
 * unchanged). */
function Count({ value, id }: { value: number; id: string }) {
  return (
    <span
      id={id}
      className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground"
    >
      {' '}
      {value}
      <span className="sr-only"> runs</span>
    </span>
  );
}

function LoadingRow({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-1.5 px-1 py-0.5 text-[11px] text-muted-foreground">
      <Spinner className="size-3" aria-hidden="true" />
      {text}
    </div>
  );
}

function ErrorRow({ message }: { message: string }) {
  return (
    <Alert variant="destructive" className="my-1 py-1 text-[11px]">
      <WarningOctagonIcon aria-hidden="true" />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

/** The wiring the row components share (built once per RunTree render). */
interface RowCtx {
  filtering: boolean;
  now: Date;
  selectedRunId: string;
  onSelectRun: (runId: string) => void;
  activeNodeKey: string | null;
  setActiveKey: (key: string) => void;
  onToggleExpand: (key: string) => void;
  isOpen: (key: string) => boolean;
  matchedSystems: Set<string> | null;
  groupVisible: (node: GroupNode) => boolean;
  runsBySystem: Map<string, MatchableRun[]>;
  fromIso?: string;
  /** Bumped on a run create/rename/delete elsewhere; keys the lazy fetches. */
  metaRev: number;
  /** Forced expansion (filtering or a drill-in scope): carets are dead
   * controls in that mode, so rows render the leaf spacer instead. */
  forced: boolean;
  onSystemRunsLoaded: (systemId: string, runs: MatchableRun[]) => void;
  /** Drill-in scope (D4's group/system params). */
  selectedGroup: string;
  selectedSystem: string;
  onSelectGroup: (groupId: string) => void;
  onSelectSystem: (systemId: string) => void;
}

/** The lazy per-system run load (US-runb.tree): mounting the component IS
 * the fetch — a system's runs query on each expansion, never a full-tree
 * dump. Day groups render from its rows; the loaded rows are reported up
 * so the keyboard walk can reach them. */
function SystemRuns({
  ctx,
  systemId,
  level,
  parentKey,
  onLoaded,
}: {
  ctx: RowCtx;
  systemId: string;
  level: number;
  parentKey: string;
  onLoaded: (runs: MatchableRun[]) => void;
}) {
  const [state] = useQuery({
    query: metadataRunsQuery,
    variables: {
      limit: METADATA_FETCH_LIMIT,
      systemId,
      from: ctx.fromIso,
    },
  });
  const runs = state.data?.runs ?? [];
  useEffect(() => {
    if (state.data) onLoaded(runs);
    // The effect re-reports when the query's data identity changes; onLoaded
    // is read at call time, so leaving it out of the deps is safe (the
    // parent rebuilds it per render, but a re-report only matters when new
    // data lands).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.data]);
  if (state.fetching && !state.data) return <LoadingRow text="Loading runs…" />;
  if (state.error) return <ErrorRow message={state.error.message} />;
  if (runs.length === 0) {
    return (
      <div
        role="treeitem"
        aria-selected="false"
        aria-level={level}
        className="px-1 py-0.5 text-[11px] text-muted-foreground"
      >
        no runs
      </div>
    );
  }
  return (
    <>
      <DaySections
        ctx={ctx}
        days={groupRunsByDay(runs, ctx.now)}
        level={level}
        parentKey={parentKey}
      />
      {/* This system's own fetch hit the cap: say so here, not only at the
          pane level — the per-system load truncates independently (D3). */}
      {fetchTruncated(runs.length, METADATA_FETCH_LIMIT) && (
        <div className="px-1 py-0.5 text-[10px] text-muted-foreground">
          Showing first {runs.length} — narrow to see more.
        </div>
      )}
    </>
  );
}

/** Day sections + their run rows (shared by both sourcing modes). Day
 * headers are run-browser section labels, not scaffold rows — they stay
 * plain treeitems — and each day's runs nest in the day's own indent
 * group, so the visual tiers step with aria-level (amendment A4: the
 * tree never collapses to one indent). */
function DaySections({
  ctx,
  days,
  level,
  parentKey,
}: {
  ctx: RowCtx;
  days: ReturnType<typeof groupRunsByDay>;
  level: number;
  parentKey: string;
}) {
  return (
    <>
      {days.map((day) => (
        <Fragment key={`${parentKey}:${day.day}`}>
          <div
            role="treeitem"
            aria-selected="false"
            aria-level={level}
            className="px-1 py-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase"
          >
            {day.label}
          </div>
          <TreeGroup id={`tree-group-day-${parentKey}:${day.day}`}>
            {day.runs.map((run) => (
              <RunRow
                key={run.id}
                ctx={ctx}
                run={run}
                level={level + 1}
                selected={run.id === ctx.selectedRunId}
              />
            ))}
          </TreeGroup>
        </Fragment>
      ))}
    </>
  );
}

/** A run leaf: a scaffold row with no caret column (it aligns under the day
 * headers), the run name in mono, and selection conveyed beyond color. */
function RunRow({
  ctx,
  run,
  level,
  selected,
  mirror = false,
}: {
  ctx: RowCtx;
  run: MatchableRun;
  level: number;
  selected: boolean;
  /** The Recent smart-list mirror. Its keys are namespaced apart from the
   * tree's, so a run shown both here and under its system branch does not
   * render twice under one node key (two tabIndex=0 rows; the walk would
   * resolve the first copy and strand the other). */
  mirror?: boolean;
}) {
  const key = mirror ? `recent-run:${run.id}` : `run:${run.id}`;
  return (
    <TreeRow
      nodeKey={key}
      level={level}
      selected={selected}
      labelId={
        mirror
          ? `tree-recent-run-name-${run.id}`
          : `tree-run-name-${run.id}`
      }
      isActive={ctx.activeNodeKey === key}
      onFocusRow={() => ctx.setActiveKey(key)}
      onRowClick={() => ctx.onSelectRun(run.id)}
      className={cn(
        'cursor-default font-mono text-[11px]',
        selected && 'bg-accent font-semibold',
      )}
    >
      {run.name}
    </TreeRow>
  );
}

/** One system row + its expanded children (the lazy fetch or the filtered
 * rows, per mode). */
function SystemRow({
  ctx,
  system,
  level,
}: {
  ctx: RowCtx;
  system: SystemNode;
  level: number;
}) {
  const key = `system:${system.systemId}`;
  const open = ctx.isOpen(key);
  const groupId = `tree-group-${system.systemId}`;
  const countId = `tree-system-count-${system.systemId}`;
  const scoped = ctx.selectedSystem === system.systemId;
  return (
    <Fragment>
      <TreeRow
        nodeKey={key}
        level={level}
        expandable={!ctx.forced}
        expanded={open}
        leafSpacer={ctx.forced}
        ownsId={groupId}
        selected={false}
        labelId={`tree-system-name-${system.systemId}`}
        nameExtraIds={countId}
        isActive={ctx.activeNodeKey === key}
        caretLabel={system.name}
        onToggle={() => ctx.onToggleExpand(key)}
        glyph={
          <CubeIcon
            aria-hidden="true"
            className={cn(TREE_TOKENS.glyph, 'text-muted-foreground')}
          />
        }
        trailing={<Count value={system.runCount} id={countId} />}
        onFocusRow={() => ctx.setActiveKey(key)}
        onRowClick={() => {
          // Drill-in (D4): the row scopes the browser to this system AND
          // toggles its expansion.
          ctx.onSelectSystem(system.systemId);
          ctx.onToggleExpand(key);
        }}
        className={cn(
          'cursor-default text-[11px]',
          scoped && 'bg-accent font-medium',
        )}
      >
        {system.name}
      </TreeRow>
      {open && (
        <TreeGroup id={groupId}>
          {ctx.filtering ? (
            <DaySections
              ctx={ctx}
              days={groupRunsByDay(ctx.runsBySystem.get(system.systemId) ?? [], ctx.now)}
              level={level + 1}
              parentKey={key}
            />
          ) : (
            <SystemRuns
              key={`${system.systemId}:${ctx.metaRev}`}
              ctx={ctx}
              systemId={system.systemId}
              level={level + 1}
              parentKey={key}
              onLoaded={(runs) => ctx.onSystemRunsLoaded(system.systemId, runs)}
            />
          )}
        </TreeGroup>
      )}
    </Fragment>
  );
}

/** One group row + its expanded subtree (subgroups then systems). */
function GroupRow({
  ctx,
  node,
  level,
}: {
  ctx: RowCtx;
  node: GroupNode;
  level: number;
}) {
  const key = `group:${node.groupId}`;
  const structural = node.children.length > 0 || node.systems.length > 0;
  const open = structural && ctx.isOpen(key);
  const groupId = `tree-group-${node.groupId}`;
  const countId = `tree-group-count-${node.groupId}`;
  const scoped = ctx.selectedGroup === node.groupId;
  return (
    <Fragment>
      <TreeRow
        nodeKey={key}
        level={level}
        expandable={!ctx.forced && structural}
        expanded={open}
        ownsId={groupId}
        selected={false}
        labelId={`tree-group-name-${node.groupId}`}
        nameExtraIds={countId}
        isActive={ctx.activeNodeKey === key}
        caretLabel={node.name}
        onToggle={() => ctx.onToggleExpand(key)}
        leafSpacer={ctx.forced || !structural}
        glyph={
          <FolderIcon
            aria-hidden="true"
            className={cn(TREE_TOKENS.glyph, 'text-muted-foreground')}
          />
        }
        trailing={<Count value={node.runCount} id={countId} />}
        onFocusRow={() => ctx.setActiveKey(key)}
        onRowClick={() => {
          // Drill-in (D4): the row scopes the browser to this group AND
          // toggles its expansion.
          ctx.onSelectGroup(node.groupId);
          if (structural) ctx.onToggleExpand(key);
        }}
        className={cn(
          'cursor-default text-[11px]',
          scoped && 'bg-accent font-medium',
        )}
      >
        <span className="font-medium">{node.name}</span>
      </TreeRow>
      {open && (
        <TreeGroup id={groupId}>
          {node.children.map((child) =>
            ctx.matchedSystems && !ctx.groupVisible(child) ? null : (
              <GroupRow key={child.groupId} ctx={ctx} node={child} level={level + 1} />
            ),
          )}
          {node.systems.map((system) =>
            ctx.matchedSystems && !ctx.matchedSystems.has(system.systemId) ? null : (
              <SystemRow key={system.systemId} ctx={ctx} system={system} level={level + 1} />
            ),
          )}
        </TreeGroup>
      )}
    </Fragment>
  );
}

export function RunTree({
  roots,
  ungrouped,
  runsBySystem,
  recent,
  filtering,
  selectedGroup,
  selectedSystem,
  onSelectGroup,
  onSelectSystem,
  fromIso,
  metaRev,
  now,
  selectedRunId,
  onSelectRun,
  expanded,
  onToggleExpand,
  onClearFilters,
}: RunTreeProps) {
  const treeRef = useRef<HTMLDivElement>(null);
  // Runs reported up by the lazy per-system loads (browsing mode), so the
  // keyboard walk can reach rows that arrived after the walk was built.
  const [loadedRuns, setLoadedRuns] = useState<Map<string, MatchableRun[]>>(
    () => new Map(),
  );
  const handleSystemRunsLoaded = useCallback(
    (systemId: string, runs: MatchableRun[]) => {
      setLoadedRuns((prev) => {
        const next = new Map(prev);
        next.set(systemId, runs);
        return next;
      });
    },
    [],
  );

  // While filtering, only systems with matches stay visible, and their
  // path force-expands (the scaffold's filter mode): search narrows the
  // tree live.
  const matchedSystems = useMemo(() => {
    if (!filtering) return null;
    const set = new Set<string>();
    for (const [systemId, runs] of runsBySystem) {
      if (runs.length > 0) set.add(systemId);
    }
    return set;
  }, [filtering, runsBySystem]);

  const groupVisible = (node: GroupNode): boolean => {
    if (!matchedSystems) return true;
    if (node.systems.some((s) => matchedSystems.has(s.systemId))) return true;
    return node.children.some(groupVisible);
  };

  // The drilled-in scope (D4's group/system params): the pruned forest is
  // one branch, so force-expand it — the selected system's runs show.
  const scoped = Boolean(selectedGroup || selectedSystem);
  // Filtering force-expands every visible node (matched paths must show
  // their runs); browsing follows the user's expansion state. The recent
  // list is exempt: it is a shortcut mirror of the tree, so force-expanding
  // it alongside the matched paths would render each run twice. It stays
  // user-controlled (collapsed by default).
  const isOpen = (key: string): boolean => {
    if (key === 'recent') return expanded[key] ?? false;
    return filtering || scoped ? true : (expanded[key] ?? false);
  };
  // Forced expansion (filtering or a drill-in scope) pins every node open,
  // so the disclosure carets are dead controls — the rows render the leaf
  // spacer instead, and the walk marks them leaves (ArrowLeft climbs).
  const forced = filtering || scoped;

  // Focusable nodes in DOM order (the roving tabindex's walk).
  const focusable = useMemo<RunFocusEntry[]>(() => {
    const list: RunFocusEntry[] = [];
    // `ns` namespaces the run-leaf keys: the tree's runs are `run:<id>`, the
    // Recent mirror's are `recent-run:<id>`, so a run shown in both does not
    // render twice under one node key.
    const walkRuns = (
      runs: MatchableRun[],
      parentKey: string,
      ns = 'run',
    ) => {
      for (const run of runs) {
        list.push({
          key: `${ns}:${run.id}`,
          parentKey,
          expandable: false,
          expanded: false,
          runId: run.id,
        });
      }
    };
    const walkSystem = (
      system: SystemNode,
      parentKey: string | null,
    ) => {
      if (matchedSystems && !matchedSystems.has(system.systemId)) return;
      const key = `system:${system.systemId}`;
      const open = isOpen(key);
      list.push({
        key,
        parentKey,
        expandable: !forced,
        expanded: !forced && open,
      });
      if (!open) return;
      if (filtering) {
        walkRuns(runsBySystem.get(system.systemId) ?? [], key);
      } else {
        // Browsing: the lazy load's rows, in the DOM's day-section order.
        const loaded = loadedRuns.get(system.systemId);
        if (loaded) {
          for (const day of groupRunsByDay(loaded, now)) {
            walkRuns(day.runs, key);
          }
        }
      }
    };
    const walkGroup = (node: GroupNode, parentKey: string | null) => {
      const key = `group:${node.groupId}`;
      const structural = node.children.length > 0 || node.systems.length > 0;
      const open = structural && isOpen(key);
      list.push({
        key,
        parentKey,
        expandable: !forced && structural,
        expanded: !forced && open,
      });
      if (!open) return;
      for (const child of node.children) {
        if (matchedSystems && !groupVisible(child)) continue;
        walkGroup(child, key);
      }
      for (const system of node.systems) {
        walkSystem(system, key);
      }
    };

    const recentOpen = isOpen('recent');
    list.push({
      key: 'recent',
      parentKey: null,
      expandable: recent.length > 0,
      expanded: recentOpen,
    });
    if (recentOpen) walkRuns(recent, 'recent', 'recent-run');
    for (const root of roots) {
      if (matchedSystems && !groupVisible(root)) continue;
      walkGroup(root, null);
    }
    for (const system of ungrouped) {
      walkSystem(system, null);
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots, ungrouped, recent, filtering, runsBySystem, expanded, matchedSystems, now, loadedRuns, selectedGroup, selectedSystem, forced]);

  // The selected run's node key. The tree copy (`run:<id>`) wins when the
  // run is walked there; a run that lives only in the Recent mirror falls
  // back to its namespaced key, keeping the pre-namespacing Tab stop.
  const selectionKey = selectedRunId
    ? focusable.some((n) => n.key === `run:${selectedRunId}`)
      ? `run:${selectedRunId}`
      : `recent-run:${selectedRunId}`
    : null;

  // The shared keyboard model (Amendment A1): roving tabindex, arrows,
  // Home/End, Enter/Space. Run leaves select; folders toggle.
  const nav = useTreeNav<RunFocusEntry>({
    focusable,
    treeRef,
    selectionKey,
    onToggleExpand: (entry) => onToggleExpand(entry.key),
    onActivate: (entry) => {
      if (entry.runId) {
        onSelectRun(entry.runId);
        return;
      }
      if (entry.expandable) onToggleExpand(entry.key);
    },
  });

  /** Shared wiring for the row components, rebuilt per render. Prop identity
   * changing never remounts a subtree — React reconciles by element type and
   * key, and nothing keys on rowCtx; the lazy per-system fetch hangs off
   * SystemRuns mounting (and its metaRev key), not on these props' identity. */
  const rowCtx: RowCtx = {
    filtering,
    now,
    selectedRunId,
    onSelectRun,
    activeNodeKey: nav.activeNodeKey,
    setActiveKey: nav.setActiveKey,
    onToggleExpand,
    isOpen,
    matchedSystems,
    groupVisible,
    runsBySystem,
    fromIso,
    metaRev,
    forced,
    onSystemRunsLoaded: handleSystemRunsLoaded,
    selectedGroup,
    selectedSystem,
    onSelectGroup,
    onSelectSystem,
  };

  const recentOpen = isOpen('recent');
  // The empty slot's message, in precedence order (CR-13): a filter with no
  // matches offers the way out; a stale drill-in scope — the pruned forest
  // came back empty — says so and offers Clear all, even while Recent still
  // has runs; otherwise the tree's structural emptiness.
  const noMatches =
    filtering && (matchedSystems?.size ?? 0) === 0 && recent.length === 0;
  const scopeEmpty = scoped && roots.length === 0 && ungrouped.length === 0;
  const structurallyEmpty =
    roots.length === 0 && ungrouped.length === 0 && recent.length === 0;
  const showNotice = noMatches || scopeEmpty || structurallyEmpty;

  return (
    <div
      ref={treeRef}
      className="relative min-h-0 flex-1 overflow-y-auto scrollbar-gutter-stable p-1"
    >
      {/* Empty states render OUTSIDE role="tree" (the scaffold/axe lesson):
          an empty tree is a message, not a tree. */}
      {showNotice && (
        <div className="px-2 py-1 text-[11px] text-muted-foreground">
          {noMatches ? (
            <span className="flex items-center gap-2">
              No matching runs.
              {onClearFilters && (
                <button
                  type="button"
                  onClick={onClearFilters}
                  className="text-link hover:underline"
                >
                  Clear filters
                </button>
              )}
            </span>
          ) : scopeEmpty ? (
            <span className="flex items-center gap-2">
              Nothing under this scope.
              {onClearFilters && (
                <button
                  type="button"
                  onClick={onClearFilters}
                  className="text-link hover:underline"
                >
                  Clear all
                </button>
              )}
            </span>
          ) : (
            'No systems or groups yet.'
          )}
        </div>
      )}
      <div
        role="tree"
        aria-label="Systems and runs"
        onKeyDown={nav.handleKeyDown}
        onKeyUp={nav.handleKeyUp}
        className="min-h-full"
      >
        {/* Recent runs: the smart list (top 5 by created, filter-respecting). */}
        {recent.length > 0 && (
          <Fragment>
            <TreeRow
              nodeKey="recent"
              level={1}
              expandable
              expanded={recentOpen}
              ownsId="tree-group-recent"
              selected={false}
              labelId="tree-recent-name"
              isActive={nav.activeNodeKey === 'recent'}
              caretLabel="Recent runs"
              onToggle={() => onToggleExpand('recent')}
              onFocusRow={() => nav.setActiveKey('recent')}
              onRowClick={() => onToggleExpand('recent')}
              className="cursor-default text-[10px] font-semibold tracking-wide text-muted-foreground uppercase"
            >
              <span className="sr-only">Recent runs</span>
              <span aria-hidden="true">Recent</span>
            </TreeRow>
            {recentOpen && (
              <TreeGroup id="tree-group-recent">
                {recent.map((run) => (
                  <RunRow
                    key={run.id}
                    ctx={rowCtx}
                    run={run}
                    level={2}
                    selected={run.id === selectedRunId}
                    mirror
                  />
                ))}
              </TreeGroup>
            )}
          </Fragment>
        )}
        {roots.map((root) =>
          matchedSystems && !groupVisible(root) ? null : (
            <GroupRow key={root.groupId} ctx={rowCtx} node={root} level={1} />
          ),
        )}
        {ungrouped.map((system) =>
          matchedSystems && !matchedSystems.has(system.systemId) ? null : (
            <SystemRow key={system.systemId} ctx={rowCtx} system={system} level={1} />
          ),
        )}
      </div>
    </div>
  );
}
