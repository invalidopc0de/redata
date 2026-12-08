import { Fragment, useMemo, useRef, useState, type RefObject } from 'react';
import {
  CaretDownIcon,
  CaretRightIcon,
  CheckIcon,
  CubeIcon,
  FolderIcon,
  PlusIcon,
  PulseIcon,
  WarningOctagonIcon,
  WaveformIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { RunChannelsQuery, RunStreamsQuery } from '@/api/generated/graphql';
import type { PlotChannel } from '@/api/timeseries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { nodeKey, type TreeNodeRef } from '@/lib/treeKeys';
import { cn } from '@/lib/utils';

/** One catalog row from `runChannels` (qualified identity + stream, D6). */
export type ChannelRow = RunChannelsQuery['runChannels'][number];
/** One stream row from `runStreams` (the tree skeleton, D7). */
export type StreamRow = RunStreamsQuery['runStreams'][number];

export interface RunNodeData {
  id: string;
  name: string;
}

/** Lazy-load state of one run's stream skeleton (fetched on run expand). */
export interface StreamLoadState {
  loading: boolean;
  error?: string;
  streams?: StreamRow[];
}

/**
 * Lazy-load state of one stream's channels (fetched when its boundary node
 * expands). The implicit '' stream's channels load with the run's skeleton —
 * they render directly under the run, so a legacy single-stream run looks
 * exactly as it always did (D7).
 */
export interface ChannelLoadState {
  loading: boolean;
  error?: string;
  channels?: ChannelRow[];
}

/**
 * The tree's working channel shape: the catalog row (which carries
 * qualifiedName + stream — the trie, the filter and the selection keys all
 * read them) plus its run pair. A strict superset of PlotChannel, so every
 * value here flows to the plot as-is; the plot just ignores the two
 * hierarchy fields it doesn't declare (a seeded session's channels never
 * had them — see PlotChannel's doc).
 */
export type TreeChannel = ChannelRow & { runId: string; runName: string };

export type TreeSelection =
  { kind: 'run'; id: string } | { kind: 'channel'; channel: TreeChannel };

interface ChannelTreeProps {
  /** The runs IN SCOPE (D11) — the tree never lists runs outside them. */
  runs: RunNodeData[];
  /**
   * Optional ref to the filter input. Explore restores focus here after
   * removing a run row (CR-5-2) — the input is the pane's stable control
   * while any run is scoped.
   */
  filterInputRef?: RefObject<HTMLInputElement | null>;
  filter: string;
  onFilterChange: (filter: string) => void;
  /** Expansion state by node key (runs, stream boundaries, groups). */
  expanded: Record<string, boolean>;
  streamsByRun: Record<string, StreamLoadState>;
  channelsByStream: Record<string, ChannelLoadState>;
  selection: TreeSelection | null;
  plottedChannelIds: ReadonlySet<string>;
  onSelect: (selection: TreeSelection) => void;
  onToggleExpand: (node: TreeNodeRef) => void;
  onAddToPlot: (channel: PlotChannel) => void;
  /**
   * Drag start for a channel row: the dragged channels — one, or the whole
   * visible multi-selection the pressed row belongs to — in visible order.
   */
  onDragStart: (channels: PlotChannel[], event: React.PointerEvent) => void;
  /** The "+" button: opens the run selector dialog (D11). */
  onAddRun: () => void;
  /**
   * Removes a scoped run from the tree (D11 amendment: scope grows AND
   * shrinks within a session). Omitted → no remove affordance renders.
   * Keyboard parity: Delete/Backspace on a focused run row.
   */
  onRemoveRun?: (runId: string) => void;
  /**
   * Shown in the tree area when the scope is empty (D11: "no runs in scope
   * — use + to add one"). The filter bar and "+" stay rendered either way —
   * they're how the scope grows.
   */
  emptyNotice?: string;
}

// ---------------------------------------------------------------------------
// The trie
// ---------------------------------------------------------------------------

/**
 * One trie node: a path segment under the run. A node is a boundary when it
 * carries a streamId (the declared stream — the dedup scope, D1); a leaf when
 * it carries a channel; otherwise it is a display-only group (name-derived,
 * never a catalog entity — D7). Ingest guarantees a node is never both leaf
 * and group/boundary (no qualified path may prefix another, D3), so the trie
 * is always unambiguous. A node CAN be one stream's boundary and another
 * stream's internal group (deeper labels pass through it) — that duality is
 * just streamId + children on the same node.
 */
interface TrieNode {
  path: string; // dot-joined segments from the run root
  label: string; // the last segment (what the row shows)
  streamId?: string;
  channel?: ChannelRow;
  children: TrieNode[];
  childIndex: Map<string, TrieNode>;
}

function refOf(node: TrieNode, runId: string): TreeNodeRef {
  if (node.channel) {
    return { kind: 'channel', runId, path: node.path, channel: node.channel };
  }
  if (node.streamId) {
    return { kind: 'stream', runId, path: node.path, streamId: node.streamId };
  }
  return { kind: 'group', runId, path: node.path };
}

/** Insert a qualified path's segment chain, creating any missing nodes. */
function ensureChain(root: TrieNode, segments: string[]): TrieNode {
  let node = root;
  for (const seg of segments) {
    let child = node.childIndex.get(seg);
    if (!child) {
      child = {
        path: node.path === '' ? seg : `${node.path}.${seg}`,
        label: seg,
        children: [],
        childIndex: new Map(),
      };
      node.children.push(child);
      node.childIndex.set(seg, child);
    }
    node = child;
  }
  return node;
}

/** Structure first (groups + boundaries, alpha), then channel leaves (alpha). */
function sortTrie(node: TrieNode): void {
  node.children.sort((a, b) => {
    const ac = a.channel ? 1 : 0;
    const bc = b.channel ? 1 : 0;
    if (ac !== bc) return ac - bc;
    return a.label.localeCompare(b.label);
  });
  for (const child of node.children) sortTrie(child);
}

/**
 * Build one run's trie: the skeleton from the stream labels (each label's
 * segment chain, the last segment marked as that stream's boundary), then
 * every loaded stream's channels inserted at their qualified paths — which
 * merges them into the skeleton and into each other (shared prefixes become
 * one group node). The implicit '' stream contributes no prefix: its channels
 * insert at the run root (D7).
 */
function buildTrie(
  streams: StreamRow[],
  channelsByStream: Record<string, ChannelLoadState>,
): TrieNode {
  const root: TrieNode = {
    path: '',
    label: '',
    children: [],
    childIndex: new Map(),
  };
  for (const s of streams) {
    if (s.label === '') continue; // implicit: no prefix, no boundary node
    const n = ensureChain(root, s.label.split('.'));
    n.streamId = s.id;
  }
  for (const s of streams) {
    for (const ch of channelsByStream[s.id]?.channels ?? []) {
      const n = ensureChain(root, ch.qualifiedName.split('.'));
      n.channel = ch;
    }
  }
  sortTrie(root);
  return root;
}

// ---------------------------------------------------------------------------
// Display projection (filter + expansion)
// ---------------------------------------------------------------------------

interface Projected {
  node: TrieNode;
  ref: TreeNodeRef;
  depth: number; // 1 for the run's direct children
  expanded: boolean;
  expandable: boolean;
  children: Projected[];
}

function channelMatches(ch: ChannelRow, q: string): boolean {
  return (
    ch.qualifiedName.toLowerCase().includes(q) ||
    ch.name.toLowerCase().includes(q) ||
    (ch.unit ?? '').toLowerCase().includes(q) ||
    ch.sourceColumn.toLowerCase().includes(q)
  );
}

/**
 * Project a node's children for rendering. Modes:
 * - 'user': fully visible; expansion is the user's state (no filter, or the
 *   run matched by name — the pre-stream-hierarchy filter semantics);
 * - 'forced': fully visible and expanded (a matched group/boundary's subtree);
 * - 'filter': a child is visible when it matches or a descendant does; every
 *   visible node is force-expanded so matches are reachable; a child that
 *   matches itself shows its whole subtree ('forced').
 */
function projectChildren(
  node: TrieNode,
  runId: string,
  depth: number,
  mode: 'user' | 'forced' | 'filter',
  q: string,
  expandedMap: Record<string, boolean>,
): Projected[] {
  const out: Projected[] = [];
  for (const child of node.children) {
    const ref = refOf(child, runId);
    const key = nodeKey(ref);
    const isLeaf = !!child.channel;
    const expandable = !isLeaf;
    if (mode === 'filter') {
      const selfMatch = isLeaf
        ? channelMatches(child.channel!, q)
        : child.label.toLowerCase().includes(q);
      if (!selfMatch) {
        const visibleKids = projectChildren(child, runId, depth + 1, mode, q, expandedMap);
        if (visibleKids.length === 0) continue;
        out.push({
          node: child,
          ref,
          depth,
          expanded: true,
          expandable,
          children: visibleKids,
        });
        continue;
      }
      // Matched: the whole subtree shows, expanded.
      out.push({
        node: child,
        ref,
        depth,
        expanded: !isLeaf,
        expandable,
        children: isLeaf
          ? []
          : projectChildren(child, runId, depth + 1, 'forced', '', expandedMap),
      });
      continue;
    }
    // 'user' or 'forced': fully visible; expansion decides the children.
    const expanded = mode === 'forced' ? !isLeaf : (expandedMap[key] ?? false);
    out.push({
      node: child,
      ref,
      depth,
      expanded,
      expandable,
      children:
        expanded && !isLeaf
          ? projectChildren(child, runId, depth + 1, 'user', '', expandedMap)
          : [],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The component
// ---------------------------------------------------------------------------

interface RunModel {
  run: RunNodeData;
  streamsLoad?: StreamLoadState;
  /** The run's projected child rows (empty when collapsed). */
  rows: Projected[];
  expanded: boolean;
  /** Skeleton settled with no streams at all: "no channels" (legacy empty run). */
  showEmptyLeaf: boolean;
  /** The implicit stream's channel load (its channels render at the run root). */
  implicitLoad?: ChannelLoadState;
}

interface FocusEntry {
  key: string;
  ref: TreeNodeRef;
  parentKey: string | null;
  expandable: boolean;
  expanded: boolean;
}

/**
 * Runs → qualified-path trie → channels (stream-hierarchy D7), hand-built
 * against the WAI-ARIA tree view pattern (shadcn/Radix ship no tree
 * component). Expanding a run loads its streams (the skeleton: one boundary
 * node per declared stream, built from the labels' segment chains); expanding
 * a boundary lazy-loads that stream's channels (`runChannels(runId:,
 * streamId:)`) and extends the trie below it. The implicit '' stream's
 * channels render directly under the run, so a legacy single-stream run looks
 * exactly as it always did. Keyboard model:
 *
 * - The tree is a single Tab stop (roving tabindex on the active node, per
 *   the pattern); arrows move focus, Home/End jump, ArrowRight expands (or
 *   moves on), ArrowLeft collapses (or moves to the parent). At the
 *   navigation boundaries the key is not prevented, so the pane keeps its
 *   native scrolling.
 * - Enter/Space activates: a run/boundary/group toggles expansion, a channel
 *   adds its series to the plot (US-ts.plot's keyboard parity for the `+`
 *   button). Space follows native-button semantics: prevented on keydown (no
 *   page scroll), activated on keyup.
 * - Selecting a node (click, arrow, or Tab focus) only updates the inspector
 *   — it never plots (the accident guard). Runs and channel leaves are
 *   selectable; groups and boundaries are folders (a row click toggles them;
 *   they are not plot series and hold no inspector state).
 *
 * The filter is client-side over loaded nodes only (the placeholder says
 * so); a run whose channels match is force-expanded while filtering, and a
 * matching group/boundary shows its whole subtree.
 *
 * Row-only treeitems (children live in DOM siblings attached via aria-owns)
 * keep each treeitem's visible text — and its accessible name — to just the
 * row, for axe's label-content-name-mismatch check; aria-owns preserves the
 * hierarchy for assistive tech.
 */
export function ChannelTree({
  runs,
  filterInputRef,
  filter,
  onFilterChange,
  expanded,
  streamsByRun,
  channelsByStream,
  selection,
  plottedChannelIds,
  onSelect,
  onToggleExpand,
  onAddToPlot,
  onDragStart,
  onAddRun,
  onRemoveRun,
  emptyNotice,
}: ChannelTreeProps) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  // The drag/plot multi-selection (Mark, 2026-12-07): ctrl/cmd-click toggles
  // a channel row in or out, shift-click extends from the anchor, a plain
  // click collapses to that row, Escape clears. Pressing a row INSIDE the
  // set and dragging drags the whole set; pressing one outside collapses
  // first (file-manager semantics). Tree-local: only the tree renders the
  // set and only drag-start consumes it; the inspector stays single-select.
  const [dragSet, setDragSet] = useState<ReadonlySet<string>>(new Set());
  const anchorRef = useRef<string | null>(null);

  const models = useMemo<RunModel[]>(() => {
    const q = filter.trim().toLowerCase();
    const result: RunModel[] = [];
    for (const run of runs) {
      const streamsLoad = streamsByRun[run.id];
      const streams = streamsLoad?.streams ?? [];
      const runExpanded = expanded[`run:${run.id}`] ?? false;
      const runMatches = q === '' || run.name.toLowerCase().includes(q);
      const implicit = streams.find((s) => s.label === '');

      const rows =
        runExpanded || q !== ''
          ? projectChildren(
              buildTrie(streams, channelsByStream),
              run.id,
              // Depth 1: the run row itself is aria-level 1, so its direct
              // children (groups/boundaries) are level 2 (CR-4-3 — the seed
              // used to be 0, putting them on the run's own level).
              1,
              q === '' || runMatches ? 'user' : 'filter',
              q,
              expanded,
            )
          : [];
      // While filtering, a run with nothing visible under it is hidden.
      if (q !== '' && !runMatches && rows.length === 0) continue;

      result.push({
        run,
        streamsLoad,
        rows,
        expanded: q !== '' && !runMatches ? true : runExpanded,
        showEmptyLeaf:
          runExpanded &&
          !streamsLoad?.loading &&
          !streamsLoad?.error &&
          streams.length === 0,
        implicitLoad: implicit ? channelsByStream[implicit.id] : undefined,
      });
    }
    return result;
  }, [runs, filter, expanded, streamsByRun, channelsByStream]);

  // Focusable nodes in DOM order (placeholder/status rows are skipped).
  const focusable = useMemo<FocusEntry[]>(() => {
    const list: FocusEntry[] = [];
    const walk = (rows: Projected[], parentKey: string | null) => {
      for (const p of rows) {
        const key = nodeKey(p.ref);
        list.push({
          key,
          ref: p.ref,
          parentKey,
          expandable: p.expandable,
          expanded: p.expanded,
        });
        if (p.expanded) walk(p.children, key);
      }
    };
    for (const m of models) {
      const runKey = `run:${m.run.id}`;
      list.push({
        key: runKey,
        ref: { kind: 'run', runId: m.run.id, path: '' },
        parentKey: null,
        expandable: true,
        expanded: m.expanded,
      });
      if (m.expanded) walk(m.rows, runKey);
    }
    return list;
  }, [models]);

  const selectionKey =
    selection === null
      ? null
      : selection.kind === 'run'
        ? `run:${selection.id}`
        : nodeKey({
            kind: 'channel',
            runId: selection.channel.runId,
            path: selection.channel.qualifiedName,
          });

  // Roving tabindex: the active node is the Tab stop. Follows focus; falls
  // back to the selection, then the first node.
  const activeNodeKey = useMemo(() => {
    const keys = focusable.map((n) => n.key);
    if (activeKey !== null && keys.includes(activeKey)) return activeKey;
    if (selectionKey !== null && keys.includes(selectionKey)) return selectionKey;
    return keys[0] ?? null;
  }, [activeKey, focusable, selectionKey]);

  const focusNode = (key: string) => {
    setActiveKey(key);
    const el = treeRef.current?.querySelector<HTMLElement>(
      `[data-node-key="${key}"]`,
    );
    if (!el) return;
    el.focus(); // onFocus syncs the active key.
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const entryFromEvent = (event: React.SyntheticEvent): FocusEntry | null => {
    // Interactive children (+ / grip / caret buttons) keep their native activation.
    if ((event.target as HTMLElement).closest('button, a, input')) return null;
    const item = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-node-key]',
    );
    if (!item) return null;
    const key = item.dataset.nodeKey ?? '';
    return focusable.find((n) => n.key === key) ?? null;
  };

  const plotChannelFor = (ref: TreeNodeRef): TreeChannel | null => {
    if (!ref.channel) return null;
    const runName = models.find((m) => m.run.id === ref.runId)?.run.name ?? '';
    return { ...ref.channel, runId: ref.runId, runName };
  };

  const activate = (entry: FocusEntry) => {
    if (entry.ref.kind === 'channel') {
      const ch = plotChannelFor(entry.ref);
      if (ch) onAddToPlot(ch);
      return;
    }
    onToggleExpand(entry.ref);
  };

  const selectEntry = (entry: FocusEntry) => {
    setActiveKey(entry.key);
    if (entry.ref.kind === 'run') {
      onSelect({ kind: 'run', id: entry.ref.runId });
    } else if (entry.ref.kind === 'channel') {
      const ch = plotChannelFor(entry.ref);
      if (ch) onSelect({ kind: 'channel', channel: ch });
    }
    // Groups and boundaries are folders: focus moves, selection does not.
  };

  /** The dragged payload: focusable (visible, DOM-ordered) channels whose id
   * is in `ids` — stale ids (channels of a since-removed run) drop out. */
  const dragPayload = (ids: ReadonlySet<string>): PlotChannel[] => {
    const out: PlotChannel[] = [];
    for (const n of focusable) {
      const id = n.ref.kind === 'channel' ? n.ref.channel?.id : undefined;
      if (!id || !ids.has(id)) continue;
      const ch = plotChannelFor(n.ref);
      if (ch) out.push(ch);
    }
    return out;
  };

  /** Channel-row pointerdown (guards applied by the row): collapse the set
   * to the pressed row unless it's already in it, then drag the set. */
  const handleRowPointerDown = (id: string, event: React.PointerEvent) => {
    let ids: ReadonlySet<string>;
    if (dragSet.has(id)) {
      ids = dragSet;
    } else {
      ids = new Set([id]);
      setDragSet(ids);
      anchorRef.current = id;
    }
    const payload = dragPayload(ids);
    if (payload.length > 0) onDragStart(payload, event);
  };

  /** Channel-row click: plain collapses the set to the row, ctrl/cmd
   * toggles it, shift extends from the anchor across the visible channels.
   * The inspector's single selection follows every variant (selectEntry). */
  const handleChannelClick = (
    entry: FocusEntry,
    event: React.MouseEvent,
  ) => {
    const id = entry.ref.channel?.id;
    if (id) {
      if (event.shiftKey && anchorRef.current !== null) {
        const visible = focusable
          .filter((n) => n.ref.kind === 'channel' && n.ref.channel)
          .map((n) => n.ref.channel!.id);
        const a = visible.indexOf(anchorRef.current);
        const b = visible.indexOf(id);
        setDragSet(
          a >= 0 && b >= 0
            ? new Set(visible.slice(Math.min(a, b), Math.max(a, b) + 1))
            : new Set([id]),
        );
      } else if (event.ctrlKey || event.metaKey) {
        setDragSet((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        anchorRef.current = id;
      } else {
        setDragSet(new Set([id]));
        anchorRef.current = id;
      }
    }
    selectEntry(entry);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const entry = entryFromEvent(event);
    if (!entry) return;
    const index = focusable.findIndex((n) => n.key === entry.key);

    switch (event.key) {
      case 'ArrowDown':
        // At the boundary: don't prevent — the pane scrolls natively.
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
          onToggleExpand(entry.ref);
        } else if (index < focusable.length - 1) {
          event.preventDefault();
          focusNode(focusable[index + 1].key);
        }
        break;
      case 'ArrowLeft':
        if (entry.expanded) {
          event.preventDefault();
          onToggleExpand(entry.ref);
        } else if (entry.parentKey !== null) {
          event.preventDefault();
          focusNode(entry.parentKey);
        }
        break;
      case 'Delete':
      case 'Backspace':
        // Keyboard parity for the run row's × (scope removal). Runs only —
        // a plotted channel is removed via its chip, never from the tree.
        if (entry.ref.kind === 'run' && onRemoveRun) {
          event.preventDefault();
          onRemoveRun(entry.ref.runId);
        }
        break;
      case 'Escape':
        // Clear the drag/plot multi-selection — the only tree state Escape
        // owns (a dialog's Escape never reaches the tree; Radix stops it).
        if (dragSet.size > 0) {
          event.preventDefault();
          setDragSet(new Set());
          anchorRef.current = null;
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
        event.preventDefault();
        activate(entry);
        break;
      case ' ':
        // Activate on keyup (native-button parity); block page scroll here.
        event.preventDefault();
        break;
    }
  };

  const handleKeyUp = (event: React.KeyboardEvent) => {
    if (event.key !== ' ') return;
    const entry = entryFromEvent(event);
    if (entry) activate(entry);
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 border-b p-2">
        <Input
          ref={filterInputRef}
          type="search"
          aria-label="Filter runs and channels"
          placeholder="Filter loaded nodes…"
          value={filter}
          onChange={(event) => onFilterChange(event.target.value)}
          className="h-7 flex-1 text-xs"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Add run to explore"
          title="Add a run to the tree"
          onClick={onAddRun}
        >
          <PlusIcon aria-hidden="true" />
        </Button>
      </div>
      {/* `relative` is load-bearing: the rows' sr-only spans are
          position:absolute, and with no positioned ancestor their
          containing block is the PAGE — they would escape this scroller's
          clip and stretch the document's scrollable overflow to the full
          tree height (the "page scrolls past the bottom" bug at vehicle
          scale). Positioning the scroller makes it their containing block,
          so they clip with everything else. */}
      <div
        ref={treeRef}
        className="relative min-h-0 flex-1 overflow-y-auto p-1"
      >
        {/* The empty states render OUTSIDE the role="tree" element: a tree
            whose only children are plain text violates ARIA's
            required-owned-elements contract (axe aria-required-children —
            the round-4 snapshot-not-found run caught it on the empty-scope
            tree), and an empty tree is a message, not a tree. The role
            element itself stays mounted (empty) so the keyboard wiring and
            the locators are state-invariant. */}
        {models.length === 0 && filter.trim() !== '' && (
          <p className="px-2 py-1 text-sm text-muted-foreground">No matches.</p>
        )}
        {models.length === 0 && filter.trim() === '' && emptyNotice && (
          <p className="px-2 py-1 text-sm text-muted-foreground">
            {emptyNotice}
          </p>
        )}
        {/* min-h-full: the empty tree (no runs scoped) must still occupy
            its panel's box — a zero-height element reads as "hidden" to
            visibility checks (Playwright) and would make "the tree loaded
            empty" unassertable (the deep-link unknown-id contract). The
            notice above it is the empty state's content; the tree element
            is the panel's stable landmark. */}
        <div
          role="tree"
          aria-label="Runs and telemetry channels"
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          className="min-h-full"
        >
          {models.map((model) => (
            <RunRows
              key={model.run.id}
              model={model}
              onRemoveRun={onRemoveRun}
              channelsByStream={channelsByStream}
              plottedChannelIds={plottedChannelIds}
              selection={selection}
              activeNodeKey={activeNodeKey}
              dragSet={dragSet}
              onSelect={selectEntry}
              onChannelClick={handleChannelClick}
              onRowPointerDown={handleRowPointerDown}
              onToggleExpand={onToggleExpand}
              onAddToPlot={onAddToPlot}
              onDragStart={onDragStart}
            />
          ))}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

interface RowHandlers {
  plottedChannelIds: ReadonlySet<string>;
  selection: TreeSelection | null;
  activeNodeKey: string | null;
  channelsByStream: Record<string, ChannelLoadState>;
  /** The drag/plot multi-selection (channel ids). */
  dragSet: ReadonlySet<string>;
  onSelect: (entry: FocusEntry) => void;
  /** Channel-row click: multi-selection modifiers + the inspector pick. */
  onChannelClick: (entry: FocusEntry, event: React.MouseEvent) => void;
  /** Channel-row pointerdown (guards applied): collapse-or-drag the set. */
  onRowPointerDown: (id: string, event: React.PointerEvent) => void;
  onToggleExpand: (node: TreeNodeRef) => void;
  onAddToPlot: (channel: PlotChannel) => void;
  /**
   * Drag start for a channel row: the dragged channels — one, or the whole
   * visible multi-selection the pressed row belongs to — in visible order.
   */
  onDragStart: (channels: PlotChannel[], event: React.PointerEvent) => void;
}

/** The row's caret button (expandable nodes only). */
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
      className="grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
    >
      {expanded ? (
        <CaretDownIcon aria-hidden="true" className="size-3" />
      ) : (
        <CaretRightIcon aria-hidden="true" className="size-3" />
      )}
    </button>
  );
}

/** A loading placeholder row (not focusable, not a treeitem). */
function LoadingRow({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-1.5 px-1 py-0.5 text-xs text-muted-foreground">
      <Spinner className="size-3" aria-hidden="true" />
      {text}
    </div>
  );
}

/** A destructive alert row. */
function ErrorRow({ message }: { message: string }) {
  return (
    <Alert variant="destructive" className="my-1 py-1.5 text-xs">
      <WarningOctagonIcon aria-hidden="true" />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

/** One run: the run treeitem + its expanded group (skeleton states + rows). */
function RunRows({
  model,
  onRemoveRun,
  ...handlers
}: RowHandlers & {
  model: RunModel;
  onRemoveRun?: (runId: string) => void;
}) {
  const { run, streamsLoad, rows, expanded, showEmptyLeaf, implicitLoad } = model;
  const runKey = `run:${run.id}`;
  const runSelected = handlers.selection?.kind === 'run' && handlers.selection.id === run.id;
  const groupId = `group-run-${run.id}`;
  const runEntry: FocusEntry = {
    key: runKey,
    ref: { kind: 'run', runId: run.id, path: '' },
    parentKey: null,
    expandable: true,
    expanded,
  };
  return (
    <Fragment>
      <div
        role="treeitem"
        aria-expanded={expanded}
        aria-selected={runSelected}
        aria-level={1}
        aria-labelledby={`run-name-${run.id}`}
        {...(expanded ? { 'aria-owns': groupId } : {})}
        data-node-key={runKey}
        tabIndex={handlers.activeNodeKey === runKey ? 0 : -1}
        onClick={(event) => {
          if (
            (event.target as HTMLElement).closest('[data-node-key]') ===
            event.currentTarget
          ) {
            handlers.onSelect(runEntry);
          }
        }}
        onFocus={(event) => {
          if (event.target === event.currentTarget) handlers.onSelect(runEntry);
        }}
        className={cn(
          'cursor-default px-1 py-0.5 text-sm',
          runSelected && 'bg-accent font-medium',
        )}
      >
        <div className="flex items-center gap-1">
          <Caret
            expanded={expanded}
            label={run.name}
            onToggle={() => handlers.onToggleExpand(runEntry.ref)}
          />
          <CubeIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="truncate" id={`run-name-${run.id}`}>
            {run.name}
          </span>
          {/* Scope removal (D11 amendment): always visible but muted — the
              complaint that prompted it was not finding the affordance.
              tabIndex -1 like the other row buttons: the row is the tree's
              tab stop, and Delete/Backspace on it is the keyboard path. */}
          {onRemoveRun && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Remove ${run.name} from explore`}
              title={`Remove ${run.name} from explore`}
              onClick={(event) => {
                event.stopPropagation(); // never select the run being removed
                onRemoveRun(run.id);
              }}
              className="grid size-6 shrink-0 cursor-default place-items-center text-muted-foreground hover:text-foreground"
            >
              <XIcon aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
      </div>
      {expanded && (
        <div role="group" id={groupId} className="ml-2.5 border-l pl-1.5">
          {streamsLoad?.loading && <LoadingRow text="Loading streams…" />}
          {streamsLoad?.error && <ErrorRow message={streamsLoad.error} />}
          {/* The implicit stream's channels load with the skeleton; while
              they are in flight the run shows the placeholder (its leaves
              render at the run root once loaded). */}
          {implicitLoad?.loading && <LoadingRow text="Loading channels…" />}
          {implicitLoad?.error && <ErrorRow message={implicitLoad.error} />}
          <NodeRows
            rows={rows}
            parentKey={runKey}
            runId={run.id}
            runName={run.name}
            {...handlers}
          />
          {showEmptyLeaf && (
            <div
              role="treeitem"
              aria-selected="false"
              aria-level={2}
              className="px-1 py-0.5 text-xs text-muted-foreground"
            >
              no channels
            </div>
          )}
        </div>
      )}
    </Fragment>
  );
}

/** A projected subtree: each node's row + its expanded children. */
function NodeRows({
  rows,
  parentKey,
  runId,
  runName,
  ...handlers
}: {
  rows: Projected[];
  parentKey: string;
  runId: string;
  runName: string;
} & RowHandlers) {
  return (
    <>
      {rows.map((p) => (
        <NodeRow
          key={nodeKey(p.ref)}
          p={p}
          parentKey={parentKey}
          runId={runId}
          runName={runName}
          {...handlers}
        />
      ))}
    </>
  );
}

function NodeRow({
  p,
  parentKey,
  runId,
  runName,
  ...handlers
}: {
  p: Projected;
  parentKey: string;
  runId: string;
  runName: string;
} & RowHandlers) {
  const { node, ref, depth, expanded, expandable } = p;
  const key = nodeKey(ref);
  const isChannel = ref.kind === 'channel';
  const isBoundary = ref.kind === 'stream';
  const channel = node.channel;
  const groupId = `group-${runId}-${node.path}`;
  const labelId = isChannel && channel
    ? `ch-name-${channel.id}`
    : `node-name-${runId}-${node.path}`;

  const plotChannel: PlotChannel | null = channel
    ? { ...channel, runId, runName }
    : null;
  const plotted = plotChannel !== null && handlers.plottedChannelIds.has(plotChannel.id);
  const selected =
    isChannel && handlers.selection?.kind === 'channel'
      ? handlers.selection.channel.id === channel!.id
      : false;

  const entry: FocusEntry = { key, ref, parentKey, expandable, expanded };
  const inDragSet =
    isChannel && channel !== undefined && handlers.dragSet.has(channel.id);

  // The boundary node's own channel load renders under it; a group's children
  // come from the skeleton and loaded channels (no fetch of their own).
  const boundaryLoad =
    isBoundary && node.streamId ? handlers.channelsByStream[node.streamId] : undefined;

  // The whole channel row is the drag surface (Mark's nit: no grip button —
  // press anywhere on the row and it grabs; startDrag's 4px threshold keeps
  // plain clicks clicks, and interactive children like the + button opt out).
  // Modifier presses are selection gestures (the click handler toggles or
  // extends the drag set) — never drag starts.
  const rowPointerDown =
    isChannel && plotChannel
      ? (event: React.PointerEvent<HTMLDivElement>) => {
          if (event.button !== 0) return;
          if ((event.target as HTMLElement).closest('button')) return;
          if (event.ctrlKey || event.metaKey || event.shiftKey) return;
          // startDrag cancels the pointerdown default, which also suppresses
          // focus-follows-click — focus the row up front so a plain click
          // keeps the focus/selection parity it always had.
          event.currentTarget.focus();
          handlers.onRowPointerDown(plotChannel.id, event);
        }
      : undefined;

  return (
    <Fragment>
      <div
        role="treeitem"
        aria-expanded={expandable ? expanded : undefined}
        aria-selected={isChannel ? selected : undefined}
        aria-level={depth + 1}
        aria-labelledby={labelId}
        title={isBoundary ? `${node.path} (stream)` : node.path}
        {...(expanded ? { 'aria-owns': groupId } : {})}
        data-node-key={key}
        {...(inDragSet ? { 'data-in-drag-set': 'true' } : {})}
        tabIndex={handlers.activeNodeKey === key ? 0 : -1}
        onClick={(event) => {
          if (
            (event.target as HTMLElement).closest('[data-node-key]') !==
            event.currentTarget
          ) {
            return;
          }
          if (isChannel) {
            handlers.onChannelClick(entry, event);
          } else if (expandable) {
            // Folder semantics: a group/boundary row click toggles it.
            handlers.onToggleExpand(ref);
          }
        }}
        onFocus={(event) => {
          if (event.target === event.currentTarget) handlers.onSelect(entry);
        }}
        onPointerDown={rowPointerDown}
        className={cn(
          'px-1 py-0.5 text-sm',
          isChannel
            ? 'cursor-grab select-none active:cursor-grabbing'
            : 'cursor-default',
          selected && 'bg-accent',
          inDragSet && !selected && 'bg-accent/40',
        )}
      >
        <div className="flex items-center gap-1">
          {/* No grip button: the row itself is the drag surface (above). The
              empty caret-column slot keeps icon alignment with sibling rows. */}
          {expandable ? (
            <Caret
              expanded={expanded}
              label={node.label}
              onToggle={() => handlers.onToggleExpand(ref)}
            />
          ) : (
            <span className="size-6 shrink-0" aria-hidden="true" />
          )}
          {isChannel ? (
            <PulseIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : isBoundary ? (
            <WaveformIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-link"
            />
          ) : (
            <FolderIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          )}
          {/* One referenced span: the visible text stays a substring of the
              accessible name (axe label-content-name-mismatch). The leaf
              shows the LAST path segment + unit — never the row count (Mark,
              PDR follow-up: it stays in the catalog and in plot-capture
              citations); the full qualified name rides the row's title.
              Boundary rows carry an sr-only "stream" so assistive tech hears
              the one semantically meaningful level (D1's dedup scope). */}
          <span className="truncate" id={labelId}>
            {node.label}
            {isChannel && channel!.unit && (
              <>
                {' '}
                <span className="text-muted-foreground">({channel!.unit})</span>
              </>
            )}
            {isBoundary && <span className="sr-only"> stream</span>}
          </span>
          {isChannel && plotChannel !== null && (
            plotted ? (
              <span className="grid size-6 shrink-0 place-items-center text-link">
                <CheckIcon aria-hidden="true" className="size-3.5" />
                <span className="sr-only" id={`ch-plotted-${channel!.id}`}>
                  plotted
                </span>
              </span>
            ) : (
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Add ${channel!.name} to plot`}
                onClick={() => handlers.onAddToPlot(plotChannel)}
                className="grid size-6 shrink-0 cursor-default place-items-center text-muted-foreground hover:text-foreground"
              >
                <PlusIcon aria-hidden="true" className="size-3.5" />
              </button>
            )
          )}
        </div>
      </div>
      {expanded && (
        <div
          role="group"
          id={groupId}
          className="ml-2.5 border-l pl-1.5"
        >
          {boundaryLoad?.loading && <LoadingRow text="Loading channels…" />}
          {boundaryLoad?.error && <ErrorRow message={boundaryLoad.error} />}
          {isBoundary &&
            boundaryLoad !== undefined &&
            !boundaryLoad.loading &&
            !boundaryLoad.error &&
            (boundaryLoad.channels ?? []).length === 0 && (
              <div
                role="treeitem"
                aria-selected="false"
                aria-level={depth + 2}
                className="px-1 py-0.5 text-xs text-muted-foreground"
              >
                no channels
              </div>
            )}
          {p.children.length > 0 && (
            <NodeRows
              rows={p.children}
              parentKey={key}
              runId={runId}
              runName={runName}
              {...handlers}
            />
          )}
        </div>
      )}
    </Fragment>
  );
}
