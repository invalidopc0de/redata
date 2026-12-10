import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  CaretDownIcon,
  CaretRightIcon,
  CubeIcon,
  FolderIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import { useQuery } from 'urql';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { METADATA_FETCH_LIMIT, metadataRunsQuery } from '@/api/operations';
import type { MatchableRun } from '@/lib/runMatch';
import {
  groupRunsByDay,
  type GroupNode,
  type SystemNode,
} from '@/lib/treeModel';
import { cn } from '@/lib/utils';

/**
 * The discovery tree (run-browser D4): recent-runs smart list, then groups
 * (server subtree counts) → systems (live counts, lazy per-system run load
 * on expand) → day groups (Today / Yesterday / date) → runs. Hand-built
 * against the WAI-ARIA tree view pattern, same as ChannelTree's precedent:
 * a single Tab stop (roving tabindex on the active node), arrows move
 * focus, Home/End jump, ArrowRight expands (or moves on), ArrowLeft
 * collapses (or moves to the parent), Enter/Space activates. Selection is
 * conveyed by more than color (bg-accent + semibold + aria-selected).
 *
 * Row sourcing has two modes, mirroring ChannelTree's user/filter duality:
 * - browsing (no search/property filter): a system's runs lazy-load on
 *   expand — one query per expansion, never a full-tree dump (US-runb.tree);
 * - filtering: rows come from the page's bounded metadata fetch, matched
 *   client-side, and matching systems force-expand so search narrows the
 *   tree live (US-runb.find).
 *
 * Row-only treeitems with aria-owns groups keep each treeitem's accessible
 * name to just its row (the ChannelTree/axe lesson).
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
  /** Inclusive created bounds for the lazy per-system fetches. */
  fromIso?: string;
  toIso?: string;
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

interface FocusEntry {
  key: string;
  parentKey: string | null;
  expandable: boolean;
  expanded: boolean;
  /** Selecting the row (runs only) — folders toggle instead. */
  runId?: string;
}

function Caret({
  expanded,
  label,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className="grid size-5 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
    >
      {expanded ? (
        <CaretDownIcon aria-hidden="true" className="size-3" />
      ) : (
        <CaretRightIcon aria-hidden="true" className="size-3" />
      )}
    </button>
  );
}

/** A count chip: mono, tight (the mockup's density). */
function Count({ value }: { value: number }) {
  return (
    <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
      {value}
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

/** The lazy per-system run load (US-runb.tree): mounting the component IS
 * the fetch — a system's runs query on each expansion, never a full-tree
 * dump. Day groups render from its rows; the loaded rows are reported up
 * so the keyboard walk can reach them. */
function SystemRuns({
  systemId,
  fromIso,
  toIso,
  now,
  selectedRunId,
  onSelectRun,
  level,
  parentKey,
  onLoaded,
}: {
  systemId: string;
  fromIso?: string;
  toIso?: string;
  now: Date;
  selectedRunId: string;
  onSelectRun: (runId: string) => void;
  level: number;
  parentKey: string;
  onLoaded: (runs: MatchableRun[]) => void;
}) {
  const [state] = useQuery({
    query: metadataRunsQuery,
    variables: {
      limit: METADATA_FETCH_LIMIT,
      systemId,
      from: fromIso,
      to: toIso,
    },
  });
  const runs = state.data?.runs ?? [];
  useEffect(() => {
    if (state.data) onLoaded(runs);
    // onLoaded identity is stable per mount (the parent keys it by system).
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
    <DaySections
      days={groupRunsByDay(runs, now)}
      level={level}
      parentKey={parentKey}
      selectedRunId={selectedRunId}
      onSelectRun={onSelectRun}
    />
  );
}

/** Day sections + their run rows (shared by both sourcing modes). */
function DaySections({
  days,
  level,
  parentKey,
  selectedRunId,
  onSelectRun,
}: {
  days: ReturnType<typeof groupRunsByDay>;
  level: number;
  parentKey: string;
  selectedRunId: string;
  onSelectRun: (runId: string) => void;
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
          {day.runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              level={level + 1}
              selected={run.id === selectedRunId}
              onSelectRun={onSelectRun}
            />
          ))}
        </Fragment>
      ))}
    </>
  );
}

function RunRow({
  run,
  level,
  selected,
  onSelectRun,
}: {
  run: MatchableRun;
  level: number;
  selected: boolean;
  onSelectRun: (runId: string) => void;
}) {
  const key = `run:${run.id}`;
  return (
    <div
      role="treeitem"
      aria-selected={selected}
      aria-level={level}
      aria-labelledby={`tree-run-name-${run.id}`}
      data-node-key={key}
      data-expandable="false"
      tabIndex={-1}
      onClick={(event) => {
        if (
          (event.target as HTMLElement).closest('[data-node-key]') !==
          event.currentTarget
        ) {
          return;
        }
        onSelectRun(run.id);
      }}
      className={cn(
        'cursor-default px-1 py-0.5 font-mono text-[11px]',
        selected && 'bg-accent font-semibold',
      )}
    >
      <span className="truncate" id={`tree-run-name-${run.id}`}>
        {run.name}
      </span>
    </div>
  );
}

/** The wiring the row components share (built once per RunTree render). */
interface RowCtx {
  filtering: boolean;
  now: Date;
  selectedRunId: string;
  onSelectRun: (runId: string) => void;
  activeNodeKey: string | null;
  onToggleExpand: (key: string) => void;
  isOpen: (key: string) => boolean;
  matchedSystems: Set<string> | null;
  groupVisible: (node: GroupNode) => boolean;
  runsBySystem: Map<string, MatchableRun[]>;
  fromIso?: string;
  toIso?: string;
  setActiveKey: (key: string) => void;
  onSystemRunsLoaded: (systemId: string, runs: MatchableRun[]) => void;
  /** Drill-in scope (D4's group/system params). */
  selectedGroup: string;
  selectedSystem: string;
  onSelectGroup: (groupId: string) => void;
  onSelectSystem: (systemId: string) => void;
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
  const selected = ctx.selectedSystem === system.systemId;
  return (
    <Fragment>
      <div
        role="treeitem"
        aria-expanded={open}
        aria-selected="false"
        aria-level={level}
        aria-labelledby={`tree-system-name-${system.systemId}`}
        {...(open ? { 'aria-owns': groupId } : {})}
        data-node-key={key}
        data-expandable="true"
        tabIndex={ctx.activeNodeKey === key ? 0 : -1}
        onFocus={(event) => {
          if (event.target === event.currentTarget) ctx.setActiveKey(key);
        }}
        onClick={(event) => {
          if (
            (event.target as HTMLElement).closest('[data-node-key]') !==
            event.currentTarget
          ) {
            return;
          }
          // Drill-in (D4): the row scopes the browser to this system AND
          // toggles its expansion.
          ctx.onSelectSystem(system.systemId);
          ctx.onToggleExpand(key);
        }}
        className={cn(
          'cursor-default px-1 py-0.5 text-[11px]',
          selected && 'bg-accent font-medium',
        )}
      >
        <div className="flex items-center gap-1">
          <Caret
            expanded={open}
            label={system.name}
            onToggle={() => ctx.onToggleExpand(key)}
          />
          <CubeIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="truncate" id={`tree-system-name-${system.systemId}`}>
            {system.name}
          </span>
          <Count value={system.runCount} />
        </div>
      </div>
      {open && (
        <div role="group" id={groupId} className="ml-2 border-l pl-1">
          {ctx.filtering ? (
            <DaySections
              days={groupRunsByDay(ctx.runsBySystem.get(system.systemId) ?? [], ctx.now)}
              level={level + 1}
              parentKey={key}
              selectedRunId={ctx.selectedRunId}
              onSelectRun={ctx.onSelectRun}
            />
          ) : (
            <SystemRuns
              systemId={system.systemId}
              fromIso={ctx.fromIso}
              toIso={ctx.toIso}
              now={ctx.now}
              selectedRunId={ctx.selectedRunId}
              onSelectRun={ctx.onSelectRun}
              level={level + 1}
              parentKey={key}
              onLoaded={(runs) => ctx.onSystemRunsLoaded(system.systemId, runs)}
            />
          )}
        </div>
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
  const expandable = node.children.length > 0 || node.systems.length > 0;
  const open = expandable && ctx.isOpen(key);
  const groupId = `tree-group-${node.groupId}`;
  const selected = ctx.selectedGroup === node.groupId;
  return (
    <Fragment>
      <div
        role="treeitem"
        aria-expanded={expandable ? open : undefined}
        aria-selected="false"
        aria-level={level}
        aria-labelledby={`tree-group-name-${node.groupId}`}
        {...(open ? { 'aria-owns': groupId } : {})}
        data-node-key={key}
        data-expandable={expandable ? 'true' : 'false'}
        tabIndex={ctx.activeNodeKey === key ? 0 : -1}
        onFocus={(event) => {
          if (event.target === event.currentTarget) ctx.setActiveKey(key);
        }}
        onClick={(event) => {
          if (
            (event.target as HTMLElement).closest('[data-node-key]') !==
            event.currentTarget
          ) {
            return;
          }
          // Drill-in (D4): the row scopes the browser to this group AND
          // toggles its expansion.
          ctx.onSelectGroup(node.groupId);
          if (expandable) ctx.onToggleExpand(key);
        }}
        className={cn(
          'cursor-default px-1 py-0.5 text-[11px]',
          selected && 'bg-accent font-medium',
        )}
      >
        <div className="flex items-center gap-1">
          {expandable ? (
            <Caret
              expanded={open}
              label={node.name}
              onToggle={() => ctx.onToggleExpand(key)}
            />
          ) : (
            <span className="size-5 shrink-0" aria-hidden="true" />
          )}
          <FolderIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span
            className="truncate font-medium"
            id={`tree-group-name-${node.groupId}`}
          >
            {node.name}
          </span>
          <Count value={node.runCount} />
        </div>
      </div>
      {open && (
        <div role="group" id={groupId} className="ml-2 border-l pl-1">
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
        </div>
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
  toIso,
  now,
  selectedRunId,
  onSelectRun,
  expanded,
  onToggleExpand,
  onClearFilters,
}: RunTreeProps) {
  const treeRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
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
  // path force-expands (ChannelTree's filter mode): search narrows the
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

  // Focusable nodes in DOM order (the roving tabindex's walk).
  const focusable = useMemo<FocusEntry[]>(() => {
    const list: FocusEntry[] = [];
    const walkRuns = (runs: MatchableRun[], parentKey: string) => {
      for (const run of runs) {
        list.push({
          key: `run:${run.id}`,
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
      list.push({ key, parentKey, expandable: true, expanded: open });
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
    const walkGroup = (
      node: GroupNode,
      level: number,
      parentKey: string | null,
    ) => {
      const key = `group:${node.groupId}`;
      const expandable = node.children.length > 0 || node.systems.length > 0;
      const open = expandable && isOpen(key);
      list.push({ key, parentKey, expandable, expanded: open });
      if (!open) return;
      for (const child of node.children) {
        if (matchedSystems && !groupVisible(child)) continue;
        walkGroup(child, level + 1, key);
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
    if (recentOpen) walkRuns(recent, 'recent');
    for (const root of roots) {
      if (matchedSystems && !groupVisible(root)) continue;
      walkGroup(root, 1, null);
    }
    for (const system of ungrouped) {
      walkSystem(system, null);
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots, ungrouped, recent, filtering, runsBySystem, expanded, matchedSystems, now, loadedRuns]);

  const activeNodeKey = useMemo(() => {
    const keys = focusable.map((n) => n.key);
    if (activeKey !== null && keys.includes(activeKey)) return activeKey;
    const selectedKey = `run:${selectedRunId}`;
    if (selectedRunId && keys.includes(selectedKey)) return selectedKey;
    return keys[0] ?? null;
  }, [activeKey, focusable, selectedRunId]);

  const focusNode = (key: string) => {
    setActiveKey(key);
    const el = treeRef.current?.querySelector<HTMLElement>(
      `[data-node-key="${key}"]`,
    );
    if (!el) return;
    el.focus();
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const entryFromEvent = (event: React.SyntheticEvent): FocusEntry | null => {
    if ((event.target as HTMLElement).closest('button, a, input')) return null;
    const item = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-node-key]',
    );
    if (!item) return null;
    const key = item.dataset.nodeKey ?? '';
    return focusable.find((n) => n.key === key) ?? null;
  };

  const activate = (entry: FocusEntry) => {
    if (entry.runId) {
      onSelectRun(entry.runId);
      return;
    }
    if (entry.expandable) onToggleExpand(entry.key);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const entry = entryFromEvent(event);
    if (!entry) return;
    const index = focusable.findIndex((n) => n.key === entry.key);
    switch (event.key) {
      case 'ArrowDown':
        if (index < focusable.length - 1) {
          event.preventDefault();
          focusNode(focusable[index + 1].key);
        }
        break;
      case 'ArrowUp':
        if (index > 0) {
          event.preventDefault();
          focusNode(focusable[index - 1].key);
        }
        break;
      case 'ArrowRight':
        if (entry.expandable && !entry.expanded) {
          event.preventDefault();
          onToggleExpand(entry.key);
        } else if (index < focusable.length - 1) {
          event.preventDefault();
          focusNode(focusable[index + 1].key);
        }
        break;
      case 'ArrowLeft':
        if (entry.expanded) {
          event.preventDefault();
          onToggleExpand(entry.key);
        } else if (entry.parentKey !== null) {
          event.preventDefault();
          focusNode(entry.parentKey);
        }
        break;
      case 'Home':
        if (focusable.length > 0) {
          event.preventDefault();
          focusNode(focusable[0].key);
        }
        break;
      case 'End':
        if (focusable.length > 0) {
          event.preventDefault();
          focusNode(focusable[focusable.length - 1].key);
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        activate(entry);
        break;
    }
  };

  /** Shared wiring for the row components (module-level so their identity
   * is stable across renders — an inline definition would remount the
   * subtree on every focus move and re-fire the lazy per-system fetch). */
  const rowCtx: RowCtx = {
    filtering,
    now,
    selectedRunId,
    onSelectRun,
    activeNodeKey,
    onToggleExpand,
    isOpen,
    matchedSystems,
    groupVisible,
    runsBySystem,
    fromIso,
    toIso,
    setActiveKey,
    onSystemRunsLoaded: handleSystemRunsLoaded,
    selectedGroup,
    selectedSystem,
    onSelectGroup,
    onSelectSystem,
  };

  const recentOpen = isOpen('recent');
  // In filtering mode the tree shows only matched systems, so "empty"
  // means no matches (the notice then offers the way out); browsing falls
  // back to the structural emptiness.
  const empty = matchedSystems
    ? matchedSystems.size === 0 && recent.length === 0
    : roots.length === 0 && ungrouped.length === 0 && recent.length === 0;

  return (
    <div
      ref={treeRef}
      className="relative min-h-0 flex-1 overflow-y-auto scrollbar-gutter-stable p-1"
    >
      {/* Empty states render OUTSIDE role="tree" (the ChannelTree/axe
          lesson): an empty tree is a message, not a tree. */}
      {empty && (
        <div className="px-2 py-1 text-[11px] text-muted-foreground">
          {filtering ? (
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
          ) : (
            'No systems or groups yet.'
          )}
        </div>
      )}
      <div
        role="tree"
        aria-label="Systems and runs"
        onKeyDown={handleKeyDown}
        className="min-h-full"
      >
        {/* Recent runs: the smart list (top 5 by created, filter-respecting). */}
        {recent.length > 0 && (
          <Fragment>
            <div
              role="treeitem"
              aria-expanded={recentOpen}
              aria-selected="false"
              aria-level={1}
              aria-labelledby="tree-recent-name"
              {...(recentOpen ? { 'aria-owns': 'tree-group-recent' } : {})}
              data-node-key="recent"
              data-expandable="true"
              tabIndex={activeNodeKey === 'recent' ? 0 : -1}
              onFocus={(event) => {
                if (event.target === event.currentTarget) setActiveKey('recent');
              }}
              onClick={(event) => {
                if (
                  (event.target as HTMLElement).closest('[data-node-key]') !==
                  event.currentTarget
                ) {
                  return;
                }
                onToggleExpand('recent');
              }}
              className="cursor-default px-1 py-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase"
            >
              <div className="flex items-center gap-1">
                <Caret
                  expanded={recentOpen}
                  label="Recent runs"
                  onToggle={() => onToggleExpand('recent')}
                />
                <span id="tree-recent-name">Recent</span>
              </div>
            </div>
            {recentOpen && (
              <div role="group" id="tree-group-recent" className="ml-2 border-l pl-1">
                {recent.map((run) => (
                  <RunRow
                    key={run.id}
                    run={run}
                    level={2}
                    selected={run.id === selectedRunId}
                    onSelectRun={onSelectRun}
                  />
                ))}
              </div>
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
