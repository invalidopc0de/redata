import { useMemo } from 'react';
import {
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  formatEpochMsUtc,
  seriesLabels,
  type PlotChannel,
} from '@/api/timeseries';
import TimeseriesPlot, { type TimeseriesPlotHandle } from './TimeseriesPlot';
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
  cursorTime: number | null;
  /** This row is the one the pointer hovers — its own hook owns the hairline. */
  isCursorSource: boolean;
  /** The seeded snapshot's frozen window, for the seeded single row. */
  initialDateWindow?: [number, number] | null;
  busy: boolean;
  onCursor: (rowId: string, t: number | null) => void;
  onToggleExpand: (rowId: string) => void;
  onRemoveRow: (rowId: string) => void;
  onZoomSettle: (rowId: string, range: [number, number]) => void;
  registerHandle: (rowId: string, handle: TimeseriesPlotHandle | null) => void;
  /** The legend column starts a reorder drag (stack mode only). */
  reorderDraggable: boolean;
  /** This row is the one being dragged (dimmed while the drag lives). */
  reorderDragging: boolean;
  /** The insertion line's edge while another row is dragged over this one. */
  insertEdge: 'top' | 'bottom' | null;
  onReorderPointerDown: (rowId: string, event: React.PointerEvent) => void;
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
  cursorTime,
  isCursorSource,
  initialDateWindow,
  busy,
  onCursor,
  onToggleExpand,
  onRemoveRow,
  onZoomSettle,
  registerHandle,
  reorderDraggable,
  reorderDragging,
  insertEdge,
  onReorderPointerDown,
}: RowPanelProps) {
  const labels = useMemo(() => seriesLabels(channels), [channels]);
  // The legend's value column: the shared cursor's snapped row read against
  // this row's own series (row-plot Fork F) — null until a cursor exists.
  const readout = useMemo(
    () =>
      cursorTime === null || data.series === null
        ? null
        : valuesAtCursorTime(data.series, cursorTime),
    [cursorTime, data.series],
  );

  return (
    <div
      data-row-id={row.id}
      className={`relative flex min-h-0 flex-1 flex-col border-b last:border-b-0${
        reorderDragging ? ' opacity-50' : ''
      }`}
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
          className={`flex w-48 shrink-0 flex-col overflow-y-auto border-r px-2 py-1.5${
            reorderDraggable ? ' cursor-grab select-none active:cursor-grabbing' : ''
          }`}
        >
          <div className="mb-1 flex items-center justify-between gap-1">
            <span className="text-xs text-muted-foreground">
              {row.channelIds.length}{' '}
              {row.channelIds.length === 1 ? 'channel' : 'channels'}
            </span>
            <span className="flex">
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
                  <MagnifyingGlassMinusIcon aria-hidden="true" className="size-3" />
                ) : (
                  <MagnifyingGlassPlusIcon aria-hidden="true" className="size-3" />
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
          </div>
          <ul className="min-h-0 space-y-0.5 text-xs">
            {channels.map((c, i) => (
              <li key={c.id} className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block size-2 shrink-0 rounded-[2px]"
                  style={{ backgroundColor: seriesColor(i) }}
                />
                <span
                  className="min-w-0 flex-1 truncate"
                  title={
                    c.unit ? `${labels[i]} (${c.unit})` : (labels[i] as string)
                  }
                >
                  {labels[i]}
                </span>
                <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                  {readout
                    ? formatValue(readout.values[i] ?? null)
                    : '—'}
                </span>
              </li>
            ))}
          </ul>
          {readout && (
            <div className="mt-1 font-mono text-[0.6875rem] tabular-nums text-muted-foreground">
              {formatEpochMsUtc(readout.x ?? cursorTime ?? 0)}
            </div>
          )}
        </div>
        <div className="relative min-h-0 flex-1">
          {data.status === 'error' && (
            <Alert
              variant="destructive"
              className="absolute inset-x-2 top-2 z-20"
            >
              <AlertDescription>{data.error}</AlertDescription>
            </Alert>
          )}
          {data.series === null && data.status === 'loading' ? (
            <div className="grid h-full place-items-center">
              <Spinner className="size-5" />
            </div>
          ) : data.series === null ? null : (
            <TimeseriesPlot
              ref={(h) => registerHandle(row.id, h)}
              channels={channels}
              series={data.series}
              initialDateWindow={initialDateWindow}
              showReadoutTable={false}
              onCursor={(t) => onCursor(row.id, t)}
              externalCursorTime={isCursorSource ? null : cursorTime}
              isCursorSource={isCursorSource}
              onZoomSettle={(range) => onZoomSettle(row.id, range)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default RowPanel;
