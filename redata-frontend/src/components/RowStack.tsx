import { useCallback, useRef, useState } from 'react';
import {
  MagnifyingGlassPlusIcon,
  XIcon,
} from '@phosphor-icons/react';
import { seriesLabels, type PlotChannel } from '@/api/timeseries';
import RowPanel from './RowPanel';
import type { TimeseriesPlotHandle } from './TimeseriesPlot';
import { ROW_MIN_HEIGHT, type Row, type RowData } from './rowModel';
import { Button } from '@/components/ui/button';

/** Where the insertion line sits while a row is being dragged. */
interface ReorderState {
  dragId: string;
  overId: string | null;
  after: boolean;
}

interface RowStackProps {
  rows: Row[];
  /** The channel registry: every channel the stack has ever been given. */
  channelsById: Record<string, PlotChannel>;
  /** Per-row query state, keyed by row id. */
  rowsData: Record<string, RowData>;
  /** The focused row (focus mode), or null for the plain stack. */
  expandedId: string | null;
  cursorTime: number | null;
  /** The row the pointer hovers — the cursor's source. */
  sourceRowId: string | null;
  /** One plot operation at a time: row controls disable mid-transition. */
  busy: boolean;
  /** A tree drag is in flight: rows light up as drop surfaces. */
  dropActive: boolean;
  /** The row under the dragged channel, for the drop highlight. */
  hoverRowId: string | null;
  /** The seeded snapshot's frozen window (the seeded single row). */
  initialDateWindow?: [number, number] | null;
  onCursor: (rowId: string, t: number | null) => void;
  onToggleExpand: (rowId: string) => void;
  onRemoveRow: (rowId: string) => void;
  onZoomSettle: (rowId: string, range: [number, number]) => void;
  registerHandle: (rowId: string, handle: TimeseriesPlotHandle | null) => void;
  /** A row was dragged onto another: reorder the stack (REQ-ts.row-arrange). */
  onReorder: (dragId: string, targetId: string, after: boolean) => void;
}

/**
 * The row stack (row-plot D1–D6): the Explore center pane's plot surface.
 * Stack mode lays the rows out in a scrolling column — each row shares the
 * available height but never drops below its kind's minimum (ROW_MIN_HEIGHT),
 * so a long stack scrolls as a list instead of crushing the charts. Focus
 * mode (a row expanded) fills the plot area with it and collapses the others
 * to header strips. Rows reorder by dragging their legend (the chart stays
 * the zoom/pan surface); every row shares one time lens and one cursor —
 * the cursor arrives from whichever row the pointer hovers and leaves on
 * its pointerup/leave; the lens rides each row's own uPlot, synced by the
 * parent's settle broadcast.
 */
function RowStack({
  rows,
  channelsById,
  rowsData,
  expandedId,
  cursorTime,
  sourceRowId,
  busy,
  dropActive,
  hoverRowId,
  initialDateWindow,
  onCursor,
  onToggleExpand,
  onRemoveRow,
  onZoomSettle,
  registerHandle,
  onReorder,
}: RowStackProps) {
  const [reorder, setReorder] = useState<ReorderState | null>(null);
  const stackRef = useRef<HTMLDivElement>(null);

  // The legend column is the row's drag surface (the tree's idiom: press
  // anywhere, 4px threshold; the row's buttons opt out). Focus mode has no
  // reorder — the expanded row fills the area and the strips are labels.
  const startReorder = useCallback(
    (rowId: string, event: React.PointerEvent) => {
      if (expandedId !== null) return;
      if (event.button !== 0) return;
      if ((event.target as HTMLElement).closest('button')) return;
      event.preventDefault(); // no text selection / native drag artifacts
      const startX = event.clientX;
      const startY = event.clientY;
      const pointerId = event.pointerId;
      let active = false;

      // The row under the pointer, and which half of it: the upper half
      // inserts above the target, the lower half below.
      const hitRow = (x: number, y: number) => {
        const els =
          stackRef.current?.querySelectorAll<HTMLElement>('[data-row-id]') ??
          [];
        for (const el of els) {
          const rect = el.getBoundingClientRect();
          if (
            rect.height > 0 &&
            x >= rect.left &&
            x <= rect.right &&
            y >= rect.top &&
            y <= rect.bottom
          ) {
            return {
              id: el.dataset.rowId ?? '',
              after: y > rect.top + rect.height / 2,
            };
          }
        }
        return null;
      };

      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        if (!active) {
          if (
            Math.hypot(
              moveEvent.clientX - startX,
              moveEvent.clientY - startY,
            ) < 4
          ) {
            return;
          }
          active = true;
          document.body.style.cursor = 'grabbing';
        }
        const hit = hitRow(moveEvent.clientX, moveEvent.clientY);
        setReorder({
          dragId: rowId,
          overId: hit && hit.id !== rowId ? hit.id : null,
          after: hit?.after ?? false,
        });
      };
      const finish = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        cleanup();
        document.body.style.cursor = '';
        const hit = active ? hitRow(upEvent.clientX, upEvent.clientY) : null;
        setReorder(null);
        if (active && hit && hit.id !== rowId) {
          onReorder(rowId, hit.id, hit.after);
        }
      };
      const cancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        // The browser took the gesture over: abort, never reorder.
        cleanup();
        document.body.style.cursor = '';
        setReorder(null);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', cancel);
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', cancel);
      try {
        event.currentTarget.setPointerCapture?.(pointerId);
      } catch {
        // capture is an optimization, not a requirement
      }
    },
    [expandedId, onReorder],
  );

  if (rows.length === 0) {
    return (
      <div className="grid h-full place-items-center px-4 text-center text-sm text-muted-foreground">
        Drag a channel here, or focus one in the tree and press Enter — each
        drop starts a row.
      </div>
    );
  }

  const expanded =
    expandedId !== null ? rows.find((r) => r.id === expandedId) : undefined;
  const strips =
    expandedId !== null ? rows.filter((r) => r.id !== expandedId) : [];

  const panelFor = (row: Row) => (
    <RowPanel
      key={row.id}
      row={row}
      channels={row.channelIds
        .map((id) => channelsById[id])
        .filter((c): c is PlotChannel => c !== undefined)}
      data={
        rowsData[row.id] ?? {
          series: null,
          status: 'idle',
          error: null,
          buckets: 0,
        }
      }
      expanded={expanded?.id === row.id}
      cursorTime={cursorTime}
      isCursorSource={sourceRowId === row.id}
      initialDateWindow={initialDateWindow}
      busy={busy}
      onCursor={onCursor}
      onToggleExpand={onToggleExpand}
      onRemoveRow={onRemoveRow}
      onZoomSettle={onZoomSettle}
      registerHandle={registerHandle}
      reorderDraggable={expandedId === null}
      reorderDragging={reorder?.dragId === row.id}
      insertEdge={
        reorder && reorder.overId === row.id
          ? reorder.after
            ? 'bottom'
            : 'top'
          : null
      }
      onReorderPointerDown={startReorder}
    />
  );

  return (
    <div
      data-dropping={dropActive ? (hoverRowId ? 'over' : 'target') : undefined}
      className="flex min-h-0 flex-1 flex-col"
    >
      {expanded ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col">
            {panelFor(expanded)}
          </div>
          <div className="shrink-0">
            {strips.map((row) => {
              const channels = row.channelIds
                .map((id) => channelsById[id])
                .filter((c): c is PlotChannel => c !== undefined);
              const labels = seriesLabels(channels);
              return (
                <div
                  key={row.id}
                  data-row-id={row.id}
                  className="flex items-center gap-2 border-t px-2 py-1"
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={false}
                    aria-label={`Expand ${labels[0] ?? row.id} to full height`}
                    onClick={() => onToggleExpand(row.id)}
                  >
                    <MagnifyingGlassPlusIcon
                      aria-hidden="true"
                      data-icon="inline-start"
                    />
                    {labels[0] ?? row.id}
                    {channels.length > 1 ? ` +${channels.length - 1}` : ''}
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
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div
          ref={stackRef}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          {rows.map((row) => (
            // Stack mode (REQ-ts.row-arrange): rows share the available
            // height but never shrink below their kind's minimum, so a long
            // stack scrolls as a list instead of crushing the charts.
            <div
              key={row.id}
              className="flex min-h-0 flex-1"
              style={{ minHeight: ROW_MIN_HEIGHT[row.kind] }}
            >
              {panelFor(row)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default RowStack;
