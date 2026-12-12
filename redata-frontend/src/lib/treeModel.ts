// The discovery tree's assembly (run-browser D4): groups → systems → day
// groups → runs, plus the recent-runs smart list. Pure functions over the
// flat server shapes (groups, systems) and the fetched run metadata, so the
// grouping math is unit-testable without mounting React.

import type { MatchableRun } from './runMatch';

/** One group node as the tree renders it: the flat server row plus its
 * assembled children (subgroups and systems). */
export interface GroupNode {
  groupId: string;
  name: string;
  parentId: string | null;
  systemCount: number;
  runCount: number;
  children: GroupNode[];
  /** The systems hanging directly off this group. */
  systems: SystemNode[];
}

/** One system node: the server row plus its run count within the fetched
 * (scope-filtered) metadata set. */
export interface SystemNode {
  systemId: string;
  name: string;
  groupId: string | null;
  runCount: number;
}

/** A server group row (the groups query's shape). */
export interface FlatGroup {
  groupId: string;
  name: string;
  parentId: string | null;
  systemCount: number;
  runCount: number;
}

/** A server system row (the systems query's shape). */
export interface FlatSystem {
  id: string;
  name: string;
  groupId: string | null;
}

/**
 * Assemble the flat group rows into a forest: roots (parentId null) with
 * their subgroups and directly-assigned systems, each sorted by name. A
 * subgroup whose parent row is missing (should not happen — the FK keeps
 * the tree whole) attaches to no root and drops out rather than orphaning
 * silently into a wrong place. Systems with no group sit at the implicit
 * root (D1's backfill) and render after the groups, ungrouped.
 *
 * `runCounts` overlays the per-system run counts within the fetched
 * (scope-filtered) metadata set — the tree's system rows show these
 * (they live-update with the filters), while the groups' systemCount/
 * runCount stay the server's whole-world subtree rollups.
 */
export function assembleGroups(
  groups: FlatGroup[],
  systems: FlatSystem[],
  runCounts: Map<string, number>,
): { roots: GroupNode[]; ungrouped: SystemNode[] } {
  const nodes = new Map<string, GroupNode>();
  for (const g of groups) {
    nodes.set(g.groupId, {
      groupId: g.groupId,
      name: g.name,
      parentId: g.parentId,
      systemCount: g.systemCount,
      runCount: g.runCount,
      children: [],
      systems: [],
    });
  }

  const systemNodes = new Map<string, SystemNode[]>();
  for (const s of systems) {
    const node: SystemNode = {
      systemId: s.id,
      name: s.name,
      groupId: s.groupId,
      runCount: runCounts.get(s.id) ?? 0,
    };
    if (s.groupId && nodes.has(s.groupId)) {
      const list = systemNodes.get(s.groupId);
      if (list) list.push(node);
      else systemNodes.set(s.groupId, [node]);
    }
  }

  const roots: GroupNode[] = [];
  const ungrouped: SystemNode[] = [];
  for (const g of groups) {
    const node = nodes.get(g.groupId)!;
    node.systems = sortByName(systemNodes.get(g.groupId) ?? [], (s) => s.name);
    if (g.parentId && nodes.has(g.parentId)) {
      nodes.get(g.parentId)!.children.push(node);
    } else if (!g.parentId) {
      roots.push(node);
    }
  }
  for (const s of systems) {
    if (!s.groupId || !nodes.has(s.groupId)) {
      ungrouped.push({
        systemId: s.id,
        name: s.name,
        groupId: null,
        runCount: runCounts.get(s.id) ?? 0,
      });
    }
  }

  sortForest(roots);
  ungrouped.sort((a, b) => a.name.localeCompare(b.name));
  return { roots, ungrouped };
}

function sortByName<T>(list: T[], name: (item: T) => string): T[] {
  return [...list].sort((a, b) => name(a).localeCompare(name(b)));
}

function sortForest(roots: GroupNode[]): void {
  roots.sort((a, b) => a.name.localeCompare(b.name));
  for (const root of roots) {
    root.children.sort((a, b) => a.name.localeCompare(b.name));
    sortForest(root.children);
  }
}

/**
 * Count the fetched runs per system. The tree's system rows show these
 * counts — they live-update with the active filters, unlike the groups'
 * server-side subtree rollups (which describe the whole world).
 */
export function countRunsBySystemIn(
  runs: MatchableRun[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const run of runs) {
    const id = run.system?.id;
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** A day section under a system: Today / Yesterday / a local date label. */
export interface DayGroup {
  /** Stable sort key: the local calendar day, YYYY-MM-DD. */
  day: string;
  label: string;
  runs: MatchableRun[];
}

function localDayKey(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/**
 * Group runs by their created day, newest day first: Today, Yesterday,
 * then the local date (US-runb.tree). Runs arrive newest-first from the
 * server; the grouping preserves that order within each day.
 */
export function groupRunsByDay(runs: MatchableRun[], now: Date): DayGroup[] {
  const todayKey = localDayKey(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = localDayKey(yesterday);

  const byDay = new Map<string, MatchableRun[]>();
  for (const run of runs) {
    const key = localDayKey(new Date(run.createdAt));
    const list = byDay.get(key);
    if (list) list.push(run);
    else byDay.set(key, [run]);
  }
  const days = [...byDay.keys()].sort((a, b) => b.localeCompare(a));
  return days.map((day) => ({
    day,
    label: day === todayKey ? 'Today' : day === yesterdayKey ? 'Yesterday' : day,
    runs: byDay.get(day)!,
  }));
}

/**
 * The recent-runs smart list (D4 item 6): the top `limit` runs by created
 * desc from the filter-respecting set. The server's order is already
 * created DESC, so the fetched set's head IS the recent list — but the set
 * here is the client-filtered one, so re-sort defensively and take the top.
 */
export function recentRuns(runs: MatchableRun[], limit: number): MatchableRun[] {
  return [...runs]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export const RECENT_LIMIT = 5;

/**
 * Drill-in scoping (run-browser D4's group/system URL params): clicking a
 * group or system in the tree scopes the browser to that branch — the
 * file-browser "navigate into" model. With a system selected the forest
 * prunes to the path leading to it; with a group selected the forest is
 * that group's subtree alone. An empty scope returns the forest unchanged.
 * A scope that matches nothing yields an empty forest (the active-filter
 * bar's removable chip is the way back out).
 */
export function scopeForest(
  roots: GroupNode[],
  ungrouped: SystemNode[],
  selectedGroupId: string,
  selectedSystemId: string,
): { roots: GroupNode[]; ungrouped: SystemNode[] } {
  if (selectedSystemId) {
    // Prune each root to the branch containing the system.
    const pruned = roots
      .map((root) => pruneRootToSystem(root, selectedSystemId))
      .filter((n): n is GroupNode => n !== null);
    const loose = ungrouped.find((s) => s.systemId === selectedSystemId);
    if (pruned.length > 0) return { roots: pruned, ungrouped: [] };
    if (loose) return { roots: [], ungrouped: [loose] };
    return { roots: [], ungrouped: [] };
  }
  if (selectedGroupId) {
    const find = (nodes: GroupNode[]): GroupNode | null => {
      for (const node of nodes) {
        if (node.groupId === selectedGroupId) return node;
        const hit = find(node.children);
        if (hit) return hit;
      }
      return null;
    };
    const group = find(roots);
    return group ? { roots: [group], ungrouped: [] } : { roots: [], ungrouped: [] };
  }
  return { roots, ungrouped };
}

/** A deep copy of `node` pruned to the branch containing `systemId`
 * (a directly-assigned system or one under a descendant group); null when
 * the system is not in this branch. */
function pruneRootToSystem(
  node: GroupNode,
  systemId: string,
): GroupNode | null {
  const hasDirect = node.systems.some((s) => s.systemId === systemId);
  const childBranches = node.children
    .map((child) => pruneRootToSystem(child, systemId))
    .filter((n): n is GroupNode => n !== null);
  if (!hasDirect && childBranches.length === 0) return null;
  return {
    ...node,
    systems: hasDirect
      ? node.systems.filter((s) => s.systemId === systemId)
      : [],
    children: childBranches,
  };
}
