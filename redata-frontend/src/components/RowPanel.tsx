import { useCallback, useMemo } from 'react';
import {
  CaretDoubleDownIcon,
  CaretDoubleUpIcon,
  CornersInIcon,
  CornersOutIcon,
  EyeIcon,
  EyeSlashIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  formatEpochMsUtc,
  seriesLabels,
  type PlotChannel,
} from '@/api/timeseries';
import type { Tag } from '@/api/tags';
import TimeseriesPlot, { type TimeseriesPlotHandle } from './TimeseriesPlot';
import { TagOverlay } from './TagOverlay';
import { OffenseMarks, type OffenseMark } from './OffenseMarks';
import type { OffenseSpanView } from '@/api/offenses';
import { formatValue, seriesColor } from './seriesStyle';
import { valuesAtCursorTime, type Row, type RowData } from './rowModel';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

interface RowPanelProps {
  row: Row;
  /** The row's channels, resolved and in legend order. */
  channels: PlotChannel[];
  data: RowData;
  /** This row is the focused one (focus mode fills the plot area with it). */
  expanded: boolean;
  /**
   * The stack's broadcast RAW pointer time (epoch ms) — the dual-cursor
   * amendment. This row floors it to its own latest data point for its
   * legend read and (when not the source) its secondary cursor; the source
   * row reads it raw.
   */
  pointerTime: number | null;
  /** This row is the one the pointer hovers — its own hook owns the hairline. */
  isCursorSource: boolean;
  /** The seeded snapshot's frozen window, for the seeded single row. */
  initialDateWindow?: [number, number] | null;
  busy: boolean;
  /** A tree drag is in flight and this row is the one under the pointer. */
  dropHovered: boolean;
  onCursor: (rowId: string, t: number | null) => void;
  onToggleExpand: (rowId: string) => void;
  onRemoveRow: (rowId: string) => void;
  onZoomSettle: (rowId: string, range: [number, number]) => void;
  /**
   * Live visual sync (CDR item 13): this row's per-event window report — the
   * stack broadcasts it to the OTHER rows immediately, so the stack moves
   * together during the gesture. The re-query stays at the settle.
   */
  onZoomInterim: (rowId: string, range: [number, number]) => void;
  /**
   * Handle registry (React 19 ref-callback contract): must return void, is
   * called with null on detach, and the parent stores handles in a ref —
   * never state (an inline ref + state registry would loop).
   */
  registerHandle: (rowId: string, handle: TimeseriesPlotHandle | null) => void;
  /** Re-query a failed row on its own (D10 — never touches the other rows). */
  onRetryRow: (rowId: string) => void;
  /**
   * Per-channel collapse (item 17): fold/unfold one channel's trace. View
   * state on the row — the row's query shape is unchanged (collapsed
   * channels stay in the query; expanding is instant), so this never
   * re-queries.
   */
  onToggleChannel: (rowId: string, channelId: string) => void;
  /** Unfold every collapsed channel of the row (the header's control). */
  onExpandAllChannels: (rowId: string) => void;
  /**
   * Per-row manual collapse (item 18): fold JUST this row to a header
   * strip — distinct from focus mode, and the flag survives focus
   * cycles. Folding the focused row exits focus with it.
   */
  onToggleRowFold: (rowId: string) => void;
  /** The legend column starts a reorder drag (stack mode only). */
  reorderDraggable: boolean;
  /** This row is the one being dragged (dimmed while the drag lives). */
  reorderDragging: boolean;
  /** The insertion line's edge while another row is dragged over this one. */
  insertEdge: 'top' | 'bottom' | null;
  onReorderPointerDown: (rowId: string, event: React.PointerEvent) => void;
  /**
   * The row's run's tags (annotations design D4/D5): the run-level ones
   * and the channel-linked ones whose channels are in this row. Explore
   * owns the fetch (live, or the snapshot's frozen set in a replay
   * session) and passes the resolved set.
   */
  tags: Tag[];
  /** The shared lens (epoch ms) — the marker positions ride it (design
   *  D4: position computed per render from the lens window). */
  tagWindow: [number, number] | null;
  /** The offending-instant marks this row carries after a board jump
   * (reviews amendment A2's D2): bands for spans, ticks for points,
   * positioned off the same lens as the tag markers. Empty (or absent)
   * for every row but the jumped one. */
  offenseMarks?: readonly OffenseMark[];
  /** The run's review offense bands this row plots (amendment A3): merged
   * spans for this row's channels, already filtered by the session's
   * cleared set and the inspector's section toggle. Rendered through the
   * tag overlay's band path as a distinct layer source. Empty (or absent)
   * for rows without the inspected run's offense channels. */
  offenseBands?: readonly OffenseSpanView[];
  /** The tag selected on the plot (marker click or list selection). */
  selectedTagId: string | null;
  /** False in snapshot replay: the frozen set renders, but placement
   *  stays off (REQ-ann.snapshot's freeze). */
  canTag: boolean;
  /** The annotate MODE (design D4), owned by the page's toolbar toggle:
   *  while on, this row's plot click places a point tag and a drag
   *  places a span; off-mode, the shipped gesture family is untouched
   *  (the overlay stops capturing). One mode for the whole stack — the
   *  gestures stay per-row. */
  tagMode: boolean;
  /** A placement gesture resolved (click = point, drag = span): the
   *  parent opens the form with the anchor and this row's context. */
  onPlaceTag: (rowId: string, anchor: { startMs: number; endMs: number | null }) => void;
  onSelectTag: (tag: Tag) => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
}

/**
 * One row of the stack (row-plot D2): a legend column — each channel's dot,
 * name, unit, and its value at the shared cursor — beside the row's chart
 * (one auto-scaled uPlot with the envelope bands). The whole panel is the
 * drop surface for merging channels (row-merge), tagged with its row id so
 * the tree's drag can hit-test it.
 */
function RowPanel({
  row,
  channels,
  data,
  expanded,
  pointerTime,
  isCursorSource,
  initialDateWindow,
  busy,
  dropHovered,
  onCursor,
  onToggleExpand,
  onRemoveRow,
  onZoomSettle,
  onZoomInterim,
  registerHandle,
  onRetryRow,
  onToggleChannel,
  onExpandAllChannels,
  onToggleRowFold,
  reorderDraggable,
  reorderDragging,
  insertEdge,
  onReorderPointerDown,
  tags,
  tagWindow,
  offenseMarks,
  offenseBands,
  selectedTagId,
  canTag,
  tagMode,
  onPlaceTag,
  onSelectTag,
  onEditTag,
  onDeleteTag,
}: RowPanelProps) {
  const labels = useMemo(() => seriesLabels(channels), [channels]);
  // Tag placement mode (design D4: a MODE, not a modifier) lives in the
  // page's toolbar toggle — one mode for the whole stack; this row only
  // hosts the placement gestures (the TagOverlay below captures them
  // while the mode is on). No re-query, no stack broadcast.
  // Per-channel collapse (item 17): the row holds the collapsed set; the
  // count reads "N/M" while any are collapsed (UR-1-6: the full "N of M
  // channels" truncated exactly when the count mattered), and the plot
  // hides the collapsed channels' traces (hiddenChannelIds below).
  const anyCollapsed = row.collapsedChannelIds.length > 0;
  const visibleCount = row.channelIds.length - row.collapsedChannelIds.length;
  // The legend's value column (row-plot Fork F; the dual-cursor amendment):
  // this row's OWN floor read against the broadcast raw pointer time — the
  // values of the row's latest data point at or before the pointer, never a
  // nearest snap. valuesAtCursorTime returns its values in SERIES order; the
  // legend reads them in CHANNEL order, so the readout is aligned by channel
  // id — a channel missing from the series reads null instead of shifting
  // onto a neighbor's value. A null x (the pointer precedes this row's first
  // data point) leaves every value null (em dash).
  const readout = useMemo(() => {
    if (pointerTime === null || data.series === null) return null;
    const at = valuesAtCursorTime(data.series, pointerTime);
    const byId = new Map<string, number | null>();
    data.series.forEach((s, i) => byId.set(s.channel.id, at.values[i] ?? null));
    return { x: at.x, values: channels.map((c) => byId.get(c.id) ?? null) };
  }, [pointerTime, data.series, channels]);
  // The legend's timestamp line reads THIS row's cursor time: the source row
  // its raw pointer time, every other row its floor-snapped read (null — em
  // dash — where the row has no data at or before the pointer).
  const stampTime = isCursorSource ? pointerTime : (readout?.x ?? null);
  // The handle's attach callback (React 19: the body returns nothing — a
  // ref callback that returns a value is read as a cleanup function).
  // Stable per row: an inline arrow would churn the registry on every
  // cursor-step re-render.
  const attachPlot = useCallback(
    (handle: TimeseriesPlotHandle | null) => {
      registerHandle(row.id, handle);
    },
    [row.id, registerHandle],
  );

  return (
    <div
      data-row-id={row.id}
      className={`relative flex min-h-0 flex-1 flex-col border-b last:border-b-0${
        reorderDragging ? ' opacity-50' : ''
      }${dropHovered ? ' ring-2 ring-link/70 ring-inset' : ''}`}
    >
      {/* The insertion line while another row is dragged over this one:
          the upper half of a row inserts above it, the lower half below. */}
      {insertEdge && (
        <div
          aria-hidden="true"
          data-insert-edge={insertEdge}
          className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-link${
            insertEdge === 'top' ? ' top-0' : ' bottom-0'
          }`}
        />
      )}
      <div className="flex min-h-0 flex-1">
        {/* The legend column is the row's drag surface for reordering (the
            tree's idiom: press anywhere on it; the buttons opt out via the
            stack's closest('button') guard). */}
        <div
          data-reorder-handle={reorderDraggable ? 'true' : undefined}
          onPointerDown={
            reorderDraggable
              ? (event) => onReorderPointerDown(row.id, event)
              : undefined
          }
          className={`flex w-48 shrink-0 flex-col overflow-y-auto scrollbar-gutter-stable border-r px-2 py-1.5${
            reorderDraggable ? ' cursor-grab select-none active:cursor-grabbing' : ''
          }`}
        >
          <div className="mb-1 flex items-center justify-between gap-1">
            <span
              className="min-w-0 truncate text-xs text-muted-foreground"
              title={
                anyCollapsed
                  ? `${visibleCount} of ${row.channelIds.length} channels shown`
                  : undefined
              }
            >
              {/* UR-1-6: the collapsed count shortens to "1/2" — the full
                  "1 of 2 channels" truncated to "1 of 2 cha…" exactly when
                  the count mattered (a channel folded). */}
              {anyCollapsed
                ? `${visibleCount}/${row.channelIds.length}`
                : `${row.channelIds.length} ${
                    row.channelIds.length === 1 ? 'channel' : 'channels'
                  }`}
            </span>
            <span className="flex items-center">
              {/* The expand-all control (item 17): present while any
                  channel is collapsed — the count alone doesn't say
                  "collapsed" at a glance. The double-down caret is the
                  unfolding direction, the fold/restore pair's language. */}
              {anyCollapsed && (
                <button
                  type="button"
                  aria-label="Expand all channels"
                  title="Expand all channels"
                  onClick={() => onExpandAllChannels(row.id)}
                  className="grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
                >
                  <CaretDoubleDownIcon aria-hidden="true" className="size-3" />
                </button>
              )}
              {/* The icon buttons center their 12px glyphs in 24px boxes —
                the negative margin cancels that inset so the × glyph's
                right edge lands on the value text's right edge instead of
                6px inside it. Both controls move together; their spacing
                is preserved. */}
              <span className="flex -mr-1.5">
                {/* The fold slot (item 18): the manual collapse — folds
                    JUST this row to a header strip, without entering focus
                    mode. The double-up caret reads as the collapse's
                    direction — the row folds UP into the strip; the strip's
                    restore mirrors it pointing down. The Windows-window
                    order [fold][focus][close]. */}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Collapse this row to a header strip"
                  disabled={busy}
                  onClick={() => onToggleRowFold(row.id)}
                >
                  <CaretDoubleUpIcon aria-hidden="true" className="size-3" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-expanded={expanded}
                  aria-label={
                    expanded
                      ? 'Restore the row stack'
                      : 'Expand this row to full height'
                  }
                  onClick={() => onToggleExpand(row.id)}
                >
                  {expanded ? (
                    <CornersInIcon aria-hidden="true" className="size-3" />
                  ) : (
                    <CornersOutIcon aria-hidden="true" className="size-3" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove this row from the plot"
                  disabled={busy}
                  onClick={() => onRemoveRow(row.id)}
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </Button>
              </span>
            </span>
          </div>
          <ul className="min-h-0 space-y-0.5 text-xs">
            {channels.map((c, i) => {
              const hidden = row.collapsedChannelIds.includes(c.id);
              return (
                <li key={c.id} className="flex items-center gap-1.5">
                  {/* The per-channel visibility toggle (item 17): an
                      open/closed eye for the show/hide it performs —
                      collapsing HIDES the trace (the y frame refits to
                      the visible channels — dimming would keep the
                      hidden channel's range hostage) and dims the entry
                      to a pill with its value hidden. */}
                  <button
                    type="button"
                    aria-label={
                      hidden
                        ? `Show ${labels[i]} in the plot`
                        : `Hide ${labels[i]} from the plot`
                    }
                    onClick={() => onToggleChannel(row.id, c.id)}
                    className="grid size-5 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
                  >
                    {hidden ? (
                      <EyeSlashIcon aria-hidden="true" className="size-3" />
                    ) : (
                      <EyeIcon aria-hidden="true" className="size-3" />
                    )}
                  </button>
                  {hidden ? (
                    <span
                      className="min-w-0 flex-1 truncate rounded-full bg-muted px-2 py-0.5 text-muted-foreground"
                      title={labels[i]}
                    >
                      {labels[i]}
                    </span>
                  ) : (
                    <>
                      <span
                        aria-hidden="true"
                        className="inline-block size-2 shrink-0 rounded-[2px]"
                        style={{ backgroundColor: seriesColor(i) }}
                      />
                      <span
                        className="min-w-0 flex-1 truncate"
                        title={labels[i]}
                      >
                        {labels[i]}
                      </span>
                      <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                        {readout ? formatValue(readout.values[i] ?? null) : '—'}
                      </span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {readout && (
            <div className="mt-1 font-mono text-[0.6875rem] tabular-nums text-muted-foreground">
              {stampTime !== null ? formatEpochMsUtc(stampTime) : '—'}
            </div>
          )}
        </div>
        {/* Tagged for the stack's inset measurement: the shared axis and
            the run navigator lay their scales out within the rows' plot
            area, which begins after this element's left edge plus the
            y-axis band (item 15). */}
        <div data-plot-area className="relative min-h-0 flex-1">
          {data.status === 'error' && (
            <Alert
              variant="destructive"
              className="absolute inset-x-2 top-2 z-20"
            >
              <AlertDescription>{data.error}</AlertDescription>
              {/* D10: the retry re-queries THIS row only — the other rows'
                  data never rides a failed row's recovery. */}
              <Button
                variant="outline"
                size="sm"
                className="mt-1 justify-self-start"
                disabled={busy}
                onClick={() => onRetryRow(row.id)}
              >
                Retry
              </Button>
            </Alert>
          )}
          {data.series === null && data.status === 'loading' ? (
            <div className="grid h-full place-items-center">
              <Spinner className="size-5" />
            </div>
          ) : data.series === null ? null : (
            <TimeseriesPlot
              ref={attachPlot}
              channels={channels}
              series={data.series}
              hiddenChannelIds={row.collapsedChannelIds}
              initialDateWindow={initialDateWindow}
              showReadoutTable={false}
              showXAxis={false}
              onCursor={(t) => onCursor(row.id, t)}
              externalCursorTime={isCursorSource ? null : pointerTime}
              isCursorSource={isCursorSource}
              onZoomSettle={(range) => onZoomSettle(row.id, range)}
              onZoomInterim={(range) => onZoomInterim(row.id, range)}
            />
          )}
          {/* The tag markers ride the same plot area (annotations design
              D4): positioned from the shared lens, never per-pixel DOM.
              The overlay captures gestures only while tag mode is on. */}
          <TagOverlay
            channels={channels}
            tags={tags}
            offenseBands={offenseBands}
            window={tagWindow}
            hiddenChannelIds={row.collapsedChannelIds}
            tagMode={tagMode}
            frozen={!canTag}
            selectedTagId={selectedTagId}
            onSelectTag={onSelectTag}
            onPlace={(anchor) => onPlaceTag(row.id, anchor)}
            onEditTag={onEditTag}
            onDeleteTag={onDeleteTag}
          />
          {/* The offending instants ride the same plot area as the tag
              markers (amendment A2's D2): positioned from the shared
              lens, clipped to the visible window. */}
          <OffenseMarks marks={offenseMarks ?? []} window={tagWindow} />
        </div>
      </div>
    </div>
  );
}

export default RowPanel;
