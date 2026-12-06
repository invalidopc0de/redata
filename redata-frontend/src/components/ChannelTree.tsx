import { Fragment, useMemo, useRef, useState } from 'react';
import {
  CaretDownIcon,
  CaretRightIcon,
  CheckIcon,
  DotsSixVerticalIcon,
  PlusIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import type { RunChannelsQuery } from '@/api/generated/graphql';
import type { PlotChannel } from '@/api/timeseries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/** One catalog row from `runChannels`. */
export type ChannelRow = RunChannelsQuery['runChannels'][number];

export interface RunNodeData {
  id: string;
  name: string;
}

/** Lazy-load state of one run's channels (fetched on expand). */
export interface ChannelLoadState {
  loading: boolean;
  error?: string;
  channels?: ChannelRow[];
}

export type TreeSelection =
  { kind: 'run'; id: string } | { kind: 'channel'; channel: PlotChannel };

interface RunModel {
  run: RunNodeData;
  expanded: boolean;
  load?: ChannelLoadState;
  /** Channels to render in the expanded group (filter applies). */
  shownChannels: ChannelRow[];
  /** True when the group is expanded but the run has no channels at all. */
  showEmptyLeaf: boolean;
}

interface FocusableNode {
  key: string;
  kind: 'run' | 'channel';
  runId: string;
  expanded?: boolean;
  channel?: PlotChannel;
}

interface ChannelTreeProps {
  runs: RunNodeData[];
  filter: string;
  onFilterChange: (filter: string) => void;
  expandedRuns: Record<string, boolean>;
  channelsByRun: Record<string, ChannelLoadState>;
  selection: TreeSelection | null;
  plottedChannelIds: ReadonlySet<string>;
  onSelect: (selection: TreeSelection) => void;
  onToggleExpand: (runId: string) => void;
  onAddToPlot: (channel: PlotChannel) => void;
  onDragStart: (channel: PlotChannel, event: React.PointerEvent) => void;
}

/**
 * Runs → channels tree, hand-built against the WAI-ARIA tree view pattern
 * (shadcn/Radix ship no tree component — design decision). Keyboard model:
 *
 * - The tree is a single Tab stop (roving tabindex on the active node, per
 *   the pattern); arrows move focus+selection, Home/End jump, ArrowRight
 *   expands (or moves into the group), ArrowLeft collapses (or moves to the
 *   parent run). At the navigation boundaries the key is not prevented, so
 *   the pane keeps its native scrolling.
 * - Enter/Space activates: a run toggles expansion, a channel adds its
 *   series to the plot (US-ts.plot's keyboard parity for the `+` button).
 *   Space follows native-button semantics: prevented on keydown (no page
 *   scroll), activated on keyup.
 * - Selecting a node (click, arrow, or Tab focus) only updates the
 *   inspector — it never plots (the accident guard).
 *
 * The filter is client-side over loaded nodes only (the placeholder says
 * so); a run whose channels match is force-expanded while filtering.
 */
export function ChannelTree({
  runs,
  filter,
  onFilterChange,
  expandedRuns,
  channelsByRun,
  selection,
  plottedChannelIds,
  onSelect,
  onToggleExpand,
  onAddToPlot,
  onDragStart,
}: ChannelTreeProps) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const models = useMemo<RunModel[]>(() => {
    const q = filter.trim().toLowerCase();
    const result: RunModel[] = [];
    for (const run of runs) {
      const load = channelsByRun[run.id];
      const channels = load?.channels ?? [];
      const runMatches = q === '' || run.name.toLowerCase().includes(q);
      const matching =
        q === ''
          ? []
          : channels.filter(
              (c) =>
                c.name.toLowerCase().includes(q) ||
                (c.unit ?? '').toLowerCase().includes(q) ||
                c.sourceColumn.toLowerCase().includes(q),
            );
      if (q !== '' && !runMatches && matching.length === 0) continue;
      // While filtering, a run shown because of matching channels is
      // force-expanded; a name-matched run keeps its expanded state.
      const expanded =
        q !== '' && !runMatches ? true : (expandedRuns[run.id] ?? false);
      const shownChannels = q === '' || runMatches ? channels : matching;
      result.push({
        run,
        expanded,
        load,
        shownChannels,
        showEmptyLeaf:
          expanded && channels.length === 0 && !load?.loading && !load?.error,
      });
    }
    return result;
  }, [runs, filter, expandedRuns, channelsByRun]);

  // Focusable nodes in DOM order (the placeholder/status rows are skipped).
  const focusable = useMemo<FocusableNode[]>(() => {
    const list: FocusableNode[] = [];
    for (const m of models) {
      list.push({
        key: `run:${m.run.id}`,
        kind: 'run',
        runId: m.run.id,
        expanded: m.expanded,
      });
      if (!m.expanded) continue;
      for (const c of m.shownChannels) {
        list.push({
          key: `ch:${c.id}`,
          kind: 'channel',
          runId: m.run.id,
          channel: { ...c, runId: m.run.id, runName: m.run.name },
        });
      }
    }
    return list;
  }, [models]);

  const selectionKey =
    selection === null
      ? null
      : selection.kind === 'run'
        ? `run:${selection.id}`
        : `ch:${selection.channel.id}`;

  // Roving tabindex: the active node is the Tab stop. Follows focus; falls
  // back to the selection, then the first node.
  const activeNodeKey = useMemo(() => {
    const keys = focusable.map((n) => n.key);
    if (activeKey !== null && keys.includes(activeKey)) return activeKey;
    if (selectionKey !== null && keys.includes(selectionKey))
      return selectionKey;
    return keys[0] ?? null;
  }, [activeKey, focusable, selectionKey]);

  const focusNode = (key: string) => {
    setActiveKey(key);
    const el = treeRef.current?.querySelector<HTMLElement>(
      `[data-node-key="${key}"]`,
    );
    if (!el) return;
    el.focus(); // onFocus syncs selection + active key.
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const nodeFromEvent = (event: React.SyntheticEvent): FocusableNode | null => {
    // Interactive children (+ / grip buttons) keep their native activation.
    if ((event.target as HTMLElement).closest('button, a, input')) return null;
    const item = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-node-key]',
    );
    if (!item) return null;
    const key = item.dataset.nodeKey ?? '';
    return focusable.find((n) => n.key === key) ?? null;
  };

  const activate = (node: FocusableNode) => {
    if (node.kind === 'run') {
      onToggleExpand(node.runId);
    } else if (node.channel) {
      onAddToPlot(node.channel);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const node = nodeFromEvent(event);
    if (!node) return;
    const index = focusable.findIndex((n) => n.key === node.key);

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
        if (node.kind === 'run' && !node.expanded) {
          event.preventDefault();
          onToggleExpand(node.runId);
        } else if (index < focusable.length - 1) {
          event.preventDefault();
          focusNode(focusable[index + 1].key);
        }
        break;
      case 'ArrowLeft':
        if (node.kind === 'run' && node.expanded) {
          event.preventDefault();
          onToggleExpand(node.runId);
        } else if (node.kind === 'channel') {
          event.preventDefault();
          focusNode(`run:${node.runId}`);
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
        activate(node);
        break;
      case ' ':
        // Activate on keyup (native-button parity); block page scroll here.
        event.preventDefault();
        break;
    }
  };

  const handleKeyUp = (event: React.KeyboardEvent) => {
    if (event.key !== ' ') return;
    const node = nodeFromEvent(event);
    if (node) activate(node);
  };

  const selectNode = (node: FocusableNode) => {
    setActiveKey(node.key);
    if (node.kind === 'run') {
      onSelect({ kind: 'run', id: node.runId });
    } else if (node.channel) {
      onSelect({ kind: 'channel', channel: node.channel });
    }
  };

  return (
    <>
      <div className="shrink-0 border-b p-2">
        <Input
          type="search"
          aria-label="Filter runs and channels"
          placeholder="Filter loaded nodes…"
          value={filter}
          onChange={(event) => onFilterChange(event.target.value)}
          className="h-7 text-xs"
        />
      </div>
      <div
        ref={treeRef}
        role="tree"
        aria-label="Runs and telemetry channels"
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        className="min-h-0 flex-1 overflow-y-auto p-1"
      >
        {models.length === 0 && filter.trim() !== '' && (
          <p className="px-2 py-1 text-sm text-muted-foreground">No matches.</p>
        )}
        {models.map((model) => {
          const runKey = `run:${model.run.id}`;
          const runSelected =
            selection?.kind === 'run' && selection.id === model.run.id;
          const load = model.load;
          const groupId = `group-${model.run.id}`;
          return (
            // Row-only treeitem: the channel group is a DOM sibling attached
            // via aria-owns. Keeping children out of the treeitem's DOM
            // subtree keeps its visible text (and axe's
            // label-content-name-mismatch check) to just the row, while
            // aria-owns preserves the parent/child hierarchy for assistive
            // tech. The run item's box no longer spans its (expanded)
            // children either, so click centers hit the row itself.
            <Fragment key={runKey}>
              <div
                role="treeitem"
                aria-expanded={model.expanded}
                aria-selected={runSelected}
                aria-level={1}
                aria-labelledby={`run-name-${model.run.id}`}
                {...(model.expanded ? { 'aria-owns': groupId } : {})}
                data-node-key={runKey}
                tabIndex={activeNodeKey === runKey ? 0 : -1}
                onClick={(event) => {
                  if (
                    (event.target as HTMLElement).closest('[data-node-key]') ===
                    event.currentTarget
                  ) {
                    selectNode({
                      key: runKey,
                      kind: 'run',
                      runId: model.run.id,
                    });
                  }
                }}
                onFocus={(event) => {
                  if (event.target === event.currentTarget) {
                    selectNode({
                      key: runKey,
                      kind: 'run',
                      runId: model.run.id,
                    });
                  }
                }}
                className={cn(
                  'cursor-default px-1 py-0.5 text-sm',
                  runSelected && 'bg-accent font-medium',
                )}
              >
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={
                      model.expanded
                        ? `Collapse ${model.run.name}`
                        : `Expand ${model.run.name}`
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleExpand(model.run.id);
                    }}
                    className="grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
                  >
                    {model.expanded ? (
                      <CaretDownIcon aria-hidden="true" className="size-3" />
                    ) : (
                      <CaretRightIcon aria-hidden="true" className="size-3" />
                    )}
                  </button>
                  <span className="truncate" id={`run-name-${model.run.id}`}>
                    {model.run.name}
                  </span>
                </div>
              </div>
              {model.expanded && (
                <div
                  role="group"
                  id={groupId}
                  className="ml-2.5 border-l pl-1.5"
                >
                  {load?.loading && (
                    <div className="flex items-center gap-1.5 px-1 py-0.5 text-xs text-muted-foreground">
                      <Spinner className="size-3" aria-hidden="true" />
                      Loading channels…
                    </div>
                  )}
                  {load?.error && (
                    <Alert
                      variant="destructive"
                      className="my-1 py-1.5 text-xs"
                    >
                      <WarningOctagonIcon aria-hidden="true" />
                      <AlertDescription>{load.error}</AlertDescription>
                    </Alert>
                  )}
                  {model.shownChannels.map((channel) => {
                    const chKey = `ch:${channel.id}`;
                    const plotted = plottedChannelIds.has(channel.id);
                    const plotChannel: PlotChannel = {
                      ...channel,
                      runId: model.run.id,
                      runName: model.run.name,
                    };
                    const channelSelected =
                      selection?.kind === 'channel' &&
                      selection.channel.id === channel.id;
                    return (
                      <div
                        key={chKey}
                        role="treeitem"
                        aria-selected={channelSelected}
                        aria-level={2}
                        aria-labelledby={
                          `ch-name-${channel.id}` +
                          (plotted ? ` ch-plotted-${channel.id}` : '')
                        }
                        data-node-key={chKey}
                        tabIndex={activeNodeKey === chKey ? 0 : -1}
                        onClick={(event) => {
                          if (
                            (event.target as HTMLElement).closest(
                              '[data-node-key]',
                            ) === event.currentTarget
                          ) {
                            selectNode({
                              key: chKey,
                              kind: 'channel',
                              runId: model.run.id,
                              channel: plotChannel,
                            });
                          }
                        }}
                        onFocus={(event) => {
                          if (event.target === event.currentTarget) {
                            selectNode({
                              key: chKey,
                              kind: 'channel',
                              runId: model.run.id,
                              channel: plotChannel,
                            });
                          }
                        }}
                        className={cn(
                          'cursor-default px-1 py-0.5 text-sm',
                          channelSelected && 'bg-accent',
                        )}
                      >
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            tabIndex={-1}
                            aria-label={`Drag ${channel.name} to plot`}
                            onPointerDown={(event) =>
                              onDragStart(plotChannel, event)
                            }
                            className="grid size-6 shrink-0 cursor-grab touch-none place-items-center text-muted-foreground select-none hover:text-foreground active:cursor-grabbing"
                          >
                            <DotsSixVerticalIcon
                              aria-hidden="true"
                              className="size-3.5"
                            />
                          </button>
                          {/* One referenced span: name + unit + row count as a
                              single text run so the visible text stays a
                              substring of the accessible name (axe
                              label-content-name-mismatch). The separator
                              spaces are DIRECT text nodes, not leading
                              characters of nested spans — accessible-name
                              computation trims leading whitespace at span
                              boundaries, which silently ate the space. */}
                          <span
                            className="truncate"
                            id={`ch-name-${channel.id}`}
                          >
                            {channel.name}
                            {channel.unit && (
                              <>
                                {' '}
                                <span className="text-muted-foreground">
                                  ({channel.unit})
                                </span>
                              </>
                            )}{' '}
                            <span className="text-xs text-muted-foreground">
                              {channel.rowCount ?? 0} rows
                            </span>
                          </span>
                          {plotted ? (
                            <span className="grid size-6 shrink-0 place-items-center text-link">
                              <CheckIcon
                                aria-hidden="true"
                                className="size-3.5"
                              />
                              <span
                                className="sr-only"
                                id={`ch-plotted-${channel.id}`}
                              >
                                plotted
                              </span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              tabIndex={-1}
                              aria-label={`Add ${channel.name} to plot`}
                              onClick={() => onAddToPlot(plotChannel)}
                              className="grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
                            >
                              <PlusIcon
                                aria-hidden="true"
                                className="size-3.5"
                              />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {model.showEmptyLeaf && (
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
        })}
      </div>
    </>
  );
}
