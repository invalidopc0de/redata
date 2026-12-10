import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { PlotChannel, SeriesResult } from '@/api/timeseries';
import RowStack from './RowStack';
import type { Row, RowData } from './rowModel';
import { installDrivableResizeObserver } from '@/test-utils/resizeObserver';

// The strips' widths ride a ResizeObserver; the drivable stub records the
// instances so the suites can fire them (the shared idiom — CR-2-3).
const { observers } = installDrivableResizeObserver(
  () => document.createElement('div'),
);

/**
 * Drive every observed strip's width. The drivable resize fires EMPTY
 * entries (O7), which leaves an entries-reading observer at its last
 * width — so the suites fire the observers with a synthetic entry instead.
 * The shared axis and the run navigator are the same width in the app
 * (both span the stack), so one width drives both.
 */
const driveStrip = (width: number) =>
  act(() => {
    for (const observer of observers) {
      observer.callback(
        [{ contentRect: { width } } as unknown as ResizeObserverEntry],
        observer,
      );
    }
  });

// The chart itself is covered by TimeseriesPlot's suite (which pins a fake
// uPlot); here the stack's own logic — legend values at the shared cursor,
// focus mode's strips, the empty state, the drop highlight — is the subject,
// so the chart is stubbed out to a plain node. The stub RECORDS the channels
// prop's identity per render: the stack must hand each plot a stable array
// across cursor-only re-renders (CR-1-1 — a churned identity re-enters
// TimeseriesPlot's creation effect, and its setData would wipe a
// mid-gesture zoom).
const plotChannelsSeen = vi.hoisted(() => ({ seen: [] as unknown[][] }));
// The plot's hidden-channel set (item 17): the stack must hand each plot
// its row's collapsedChannelIds — the query shape is unchanged, the plot
// hides the traces view-side.
const plotHiddenSeen = vi.hoisted(() => ({ seen: [] as unknown[] }));

vi.mock('./TimeseriesPlot', async (importOriginal) => {
  // The real module rides along for its exports (Y_AXIS_WIDTH — the
  // stack's inset measurement reads the pinned band width); only the
  // component is stubbed.
  const actual = await importOriginal<typeof import('./TimeseriesPlot')>();
  return {
    ...actual,
    default: (props: { channels: unknown[]; hiddenChannelIds?: unknown[] }) => {
      plotChannelsSeen.seen.push(props.channels);
      plotHiddenSeen.seen.push(props.hiddenChannelIds);
      return <div data-testid="plot-stub" />;
    },
  };
});

const channel = (id: string, name: string, unit: string | null): PlotChannel => ({
  id,
  name,
  unit,
  sourceColumn: name,
  rowCount: 11,
  tsMin: '1970-01-01T00:00:00Z',
  tsMax: '1970-01-01T00:01:40Z',
  runId: 'run-1',
  runName: 'Static Fire #7',
});

const CH_A = channel('ch-a', 'alpha', 'lbf');
const CH_B = channel('ch-b', 'beta', null);

// A 10s-bucket grid over [0, 100] s: bucket idx 2 holds 20 for alpha and 5
// for beta — the values the cursor readout must surface in the legends.
const seriesFor = (id: string, at: (number | null)[]): SeriesResult[] => [
  {
    channel: { id, name: id, unit: null },
    timestamps: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    values: at,
    valuesMin: at,
    valuesMax: at,
  },
];

const ROW_A: Row = {
  id: 'r1',
  kind: 'numeric',
  channelIds: ['ch-a'],
  collapsedChannelIds: [],
  folded: false,
};
const ROW_B: Row = {
  id: 'r2',
  kind: 'numeric',
  channelIds: ['ch-b'],
  collapsedChannelIds: [],
  folded: false,
};

const DATA: Record<string, RowData> = {
  r1: {
    series: seriesFor('ch-a', [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]),
    status: 'ok',
    error: null,
    buckets: 11,
  },
  r2: {
    series: seriesFor('ch-b', [0, 2, 5, 7, 9, 11, 13, 15, 17, 19, 21]),
    status: 'ok',
    error: null,
    buckets: 11,
  },
};

const renderStack = (overrides: Partial<Parameters<typeof RowStack>[0]> = {}) =>
  render(
    <RowStack
      rows={[ROW_A, ROW_B]}
      channelsById={{ 'ch-a': CH_A, 'ch-b': CH_B }}
      rowsData={DATA}
      expandedId={null}
      pointerTime={20_000}
      sourceRowId="r1"
      busy={false}
      dropActive={false}
      dropHover={false}
      hoverRowId={null}
      onCursor={() => {}}
      onToggleExpand={() => {}}
      onRemoveRow={() => {}}
      onZoomSettle={() => {}}
      onZoomInterim={() => {}}
      onRetryRow={() => {}}
      onToggleChannel={() => {}}
      onExpandAllChannels={() => {}}
      onToggleRowFold={() => {}}
      registerHandle={() => {}}
      onReorder={() => {}}
      onNavigatorInterim={() => {}}
      onNavigatorCommit={() => {}}
      tagsByRun={{}}
      selectedTagId={null}
      canTag={true}
      tagMode={false}
      onPlaceTag={() => {}}
      onSelectTag={() => {}}
      onEditTag={() => {}}
      onDeleteTag={() => {}}
      {...overrides}
    />,
  );

// --- The shared time axis's geometry (item 15) --------------------------------

const ROWS = [ROW_A, ROW_B];
const CHANNELS_BY_ID = { 'ch-a': CH_A, 'ch-b': CH_B };

/** A stack with a lens over [0, 100s] — the axis's subject. `rowsData`
 *  is a parameter so a test can re-render with a FRESH identity (the
 *  measurement re-runs with it, exactly as the query landing triggers it
 *  in the app). */
const axisStackElement = (rowsData: Record<string, RowData>) => (
  <RowStack
    rows={ROWS}
    channelsById={CHANNELS_BY_ID}
    rowsData={rowsData}
    expandedId={null}
    pointerTime={20_000}
    sourceRowId="r1"
    busy={false}
    dropActive={false}
    dropHover={false}
    hoverRowId={null}
    axisRange={[0, 100_000]}
    onCursor={() => {}}
    onToggleExpand={() => {}}
    onRemoveRow={() => {}}
    onZoomSettle={() => {}}
    onZoomInterim={() => {}}
    onRetryRow={() => {}}
    onToggleChannel={() => {}}
    onExpandAllChannels={() => {}}
    onToggleRowFold={() => {}}
    registerHandle={() => {}}
    onReorder={() => {}}
    onNavigatorInterim={() => {}}
    onNavigatorCommit={() => {}}
    tagsByRun={{}}
    selectedTagId={null}
    canTag={true}
    tagMode={false}
    onPlaceTag={() => {}}
    onSelectTag={() => {}}
    onEditTag={() => {}}
    onDeleteTag={() => {}}
  />
);

/** Stub an element's rect so its left edge reads `left` (the inset
 *  measurement reads getBoundingClientRect; jsdom reports zeros). */
const stubLeftAt = (el: Element, left: number) => {
  el.getBoundingClientRect = () =>
    ({
      left,
      right: left + 400,
      top: 0,
      bottom: 180,
      width: 400,
      height: 180,
      x: left,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
};

const stripLabels = () =>
  [...screen.getByTestId('stack-time-axis').querySelectorAll('span')] as (
    | HTMLElement
  )[];

describe('RowStack', () => {
  it('shows the drop hint while the stack is empty', () => {
    renderStack({ rows: [] });
    expect(screen.getByText(/Drag a channel here/)).toBeDefined();
  });

  it('tags every row as a drop surface and names its channels', () => {
    renderStack();
    expect(document.querySelectorAll('[data-row-id]')).toHaveLength(2);
    // The legend names carry the unit, as seriesLabels renders them.
    expect(screen.getByText('alpha (lbf)')).toBeDefined();
    expect(screen.getByText('beta')).toBeDefined();
  });

  it('shows each row’s value at the shared cursor in its legend', () => {
    renderStack();
    // The cursor sits on bucket idx 2 (20 s): alpha reads 20, beta reads 5.
    const legends = [...document.querySelectorAll('[data-row-id]')];
    expect(legends[0].textContent).toContain('20');
    expect(legends[1].textContent).toContain('5');
    // The cursor timestamp rides the legend too (epoch ms 20000 = 00:00:20).
    expect(legends[0].textContent).toContain('00:00:20');
  });

  it('shows no values before a cursor exists', () => {
    renderStack({ pointerTime: null, sourceRowId: null });
    const legends = [...document.querySelectorAll('[data-row-id]')];
    expect(legends[0].textContent).toContain('—');
  });

  it('reads the source row at the RAW pointer time and the other row floored', () => {
    // The pointer sits BETWEEN the 20 s and 30 s buckets. The source row
    // (r1) stamps its RAW pointer time (00:00:25); the other row (r2) stamps
    // its OWN floor-snapped cursor time (20 s → 00:00:20). Both read their
    // values from the floored bucket (alpha 20, beta 5).
    renderStack({ pointerTime: 25_000, sourceRowId: 'r1' });
    const legends = [...document.querySelectorAll('[data-row-id]')];
    expect(legends[0].textContent).toContain('00:00:25');
    expect(legends[0].textContent).toContain('20');
    expect(legends[1].textContent).toContain('00:00:20');
    expect(legends[1].textContent).toContain('5');
  });

  it('focus mode fills with the expanded row and collapses the others to strips', () => {
    renderStack({ expandedId: 'r1' });
    const expanded = screen.getByLabelText('Restore the row stack');
    expect(expanded.getAttribute('aria-expanded')).toBe('true');
    const strip = screen.getByLabelText('Expand beta to full height');
    expect(strip.getAttribute('aria-expanded')).toBe('false');
    // The collapsed row's chart is gone — only its strip remains.
    expect(screen.getAllByTestId('plot-stub')).toHaveLength(1);
  });

  it('orders the row header controls Windows-style — fold slot, focus, close (item 19)', () => {
    renderStack();
    const r1 = document.querySelector<HTMLElement>('[data-row-id="r1"]')!;
    const focus = within(r1).getByLabelText('Expand this row to full height');
    const close = within(r1).getByLabelText('Remove this row from the plot');
    // The focus button precedes the close in DOM order (the fold slot the
    // spacer reserves precedes both — item 18 fills it). The × stays
    // close-only: no glyph does double duty (Mark's rule).
    expect(
      focus.compareDocumentPosition(close) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('lights the stack and the row under a dragged channel', () => {
    renderStack({ dropActive: true, hoverRowId: 'r2' });
    const stack = document.querySelector('[data-dropping]');
    expect(stack?.getAttribute('data-dropping')).toBe('over');
    // The highlight is VISIBLE, not just the attribute (CR-1-7): the whole
    // stack rings while a drag is in flight, and the row under the pointer
    // rings as the merge target — the others stay plain.
    expect(stack?.className).toContain('ring-2');
    expect(
      document.querySelector('[data-row-id="r2"]')?.className,
    ).toContain('ring-2');
    expect(
      document.querySelector('[data-row-id="r1"]')?.className,
    ).not.toContain('ring-2');
  });

  // The drop-target preview (REQ-ts.row-create, CDR feedback): a drag over
  // EMPTY plot space footprints where the appended row will land; a drag
  // over a row keeps the ring (no placeholder); no drag, no placeholder.
  it('footprints the landing during an empty-space drag, at the end of the stack', () => {
    const { container } = renderStack({
      dropActive: true,
      dropHover: true,
      hoverRowId: null,
    });
    const placeholder = screen.getByTestId('row-drop-placeholder');
    // The landing is "append at the end": the ghost is the LAST item of the
    // scrolling column, after every row.
    const column = container.querySelector('.overflow-y-auto')!;
    expect(column.lastElementChild).toBe(placeholder);
    // It is inert — it can never steal the drop.
    expect(placeholder.className).toContain('pointer-events-none');
    // No row is highlighted (the pointer is over empty space, not a row).
    expect(
      document.querySelector('[data-row-id="r2"]')?.className,
    ).not.toContain('ring-2');
  });

  it('keeps the ring and drops the placeholder when the drag is over a row', () => {
    renderStack({ dropActive: true, dropHover: true, hoverRowId: 'r2' });
    expect(screen.queryByTestId('row-drop-placeholder')).toBeNull();
    expect(
      document.querySelector('[data-row-id="r2"]')?.className,
    ).toContain('ring-2');
  });

  it('shows no placeholder when the drag is not over the plot pane', () => {
    // Armed but outside the plot pane (dropHover false): no footprint.
    renderStack({ dropActive: true, dropHover: false, hoverRowId: null });
    expect(screen.queryByTestId('row-drop-placeholder')).toBeNull();
    // No drag at all: no footprint.
    renderStack({ dropActive: false, dropHover: false, hoverRowId: null });
    expect(screen.queryByTestId('row-drop-placeholder')).toBeNull();
  });

  it('replaces the empty-state hint with the footprint while dragging over an empty stack', () => {
    renderStack({
      rows: [],
      dropActive: true,
      dropHover: true,
      hoverRowId: null,
    });
    expect(screen.queryByTestId('row-drop-placeholder')).not.toBeNull();
    expect(screen.queryByText(/Drag a channel here/)).toBeNull();
  });

  it('a failed row offers a Retry that re-queries just that row', () => {
    const onRetryRow = vi.fn();
    renderStack({
      rowsData: {
        ...DATA,
        r1: { series: null, status: 'error', error: 'boom', buckets: 0 },
      },
      onRetryRow,
    });
    const r1 = document.querySelector<HTMLElement>('[data-row-id="r1"]')!;
    fireEvent.click(within(r1).getByRole('button', { name: 'Retry' }));
    expect(onRetryRow).toHaveBeenCalledWith('r1');
  });

  it('renders the shared time axis when a lens is given (D5)', () => {
    renderStack({ axisRange: [0, 100_000] });
    expect(screen.getByTestId('stack-time-axis')).toBeInTheDocument();
  });

  it('shows the run navigator with a plotted window, and hides it without one (item 14)', () => {
    // Present: rows + a window for the brush to rest on.
    const { unmount } = renderStack({ axisRange: [0, 100_000] });
    expect(screen.getByTestId('run-navigator')).toBeInTheDocument();
    unmount();
    // Hidden on an empty stack: no plotted range to navigate.
    renderStack({ rows: [], axisRange: [0, 100_000] });
    expect(screen.queryByTestId('run-navigator')).toBeNull();
    // Hidden before a window exists (the axis strip hides with it).
    renderStack();
    expect(screen.queryByTestId('run-navigator')).toBeNull();
  });

  it('lays every tick label within the plot area x-range (item 15)', () => {
    // The inset is measured from the RENDERED rows: the plot area's left
    // edge relative to the stack root. jsdom reports zero rects, so the
    // test stubs the measured element and re-renders with fresh row data
    // — in the app the query landing is the trigger that re-measures (the
    // plots appear with it).
    const { rerender } = render(axisStackElement(DATA));
    stubLeftAt(document.querySelector('[data-plot-area]')!, 192);
    rerender(axisStackElement({ ...DATA }));
    driveStrip(800);

    const labels = stripLabels();
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      const left = parseFloat(label.style.left);
      // The plot area begins at the legend column (192px, stubbed) plus
      // the pinned 64px y-axis band; every label sits on its gridline
      // within [inset, strip width] — none lands under the legend chrome.
      expect(left).toBeGreaterThanOrEqual(256);
      expect(left).toBeLessThanOrEqual(800);
    }
  });

  it('the inset follows the rendered legend width, not a constant', () => {
    // A different stubbed legend width moves the inset with it: the
    // measurement reads the DOM, so a future legend-width change cannot
    // drift the labels off their gridlines.
    const { rerender } = render(axisStackElement(DATA));
    stubLeftAt(document.querySelector('[data-plot-area]')!, 300);
    rerender(axisStackElement({ ...DATA }));
    driveStrip(800);

    const labels = stripLabels();
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      // 300px legend + the 64px band.
      expect(parseFloat(label.style.left)).toBeGreaterThanOrEqual(364);
    }
  });

  it('a cursor-only re-render hands the plots a stable channels identity', () => {
    // The rows/channelsById identities are the memo's keys — held stable
    // across the two renders, exactly as the parent's state holds them;
    // only the cursor moves.
    const ROWS = [ROW_A, ROW_B];
    const CHANNELS_BY_ID = { 'ch-a': CH_A, 'ch-b': CH_B };
    const element = (pointerTime: number | null) => (
      <RowStack
        rows={ROWS}
        channelsById={CHANNELS_BY_ID}
        rowsData={DATA}
        expandedId={null}
        pointerTime={pointerTime}
        sourceRowId="r1"
        busy={false}
        dropActive={false}
        dropHover={false}
        hoverRowId={null}
        onCursor={() => {}}
        onToggleExpand={() => {}}
        onRemoveRow={() => {}}
        onZoomSettle={() => {}}
        onZoomInterim={() => {}}
        onRetryRow={() => {}}
        onToggleChannel={() => {}}
        onExpandAllChannels={() => {}}
        onToggleRowFold={() => {}}
        registerHandle={() => {}}
        onReorder={() => {}}
        onNavigatorInterim={() => {}}
        onNavigatorCommit={() => {}}
        tagsByRun={{}}
        selectedTagId={null}
        canTag={true}
        tagMode={false}
        onPlaceTag={() => {}}
        onSelectTag={() => {}}
        onEditTag={() => {}}
        onDeleteTag={() => {}}
      />
    );
    plotChannelsSeen.seen.length = 0;
    const { rerender } = render(element(20_000));
    rerender(element(30_000));
    // Three renders — mount, the inset measurement's state landing (item
    // 15), and the cursor step — × two rows — and each row's array is the
    // SAME object across all of them (resolved once per
    // [rows, channelsById]).
    expect(plotChannelsSeen.seen).toHaveLength(6);
    expect(plotChannelsSeen.seen[0]).toBe(plotChannelsSeen.seen[2]);
    expect(plotChannelsSeen.seen[0]).toBe(plotChannelsSeen.seen[4]);
    expect(plotChannelsSeen.seen[1]).toBe(plotChannelsSeen.seen[3]);
    expect(plotChannelsSeen.seen[1]).toBe(plotChannelsSeen.seen[5]);
  });
});
describe('RowStack arrangement (REQ-ts.row-arrange)', () => {
  /** Stub a row's geometry: hit-testing reads getBoundingClientRect. */
  const stubRect = (el: Element, top: number, height: number) => {
    el.getBoundingClientRect = () =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: 400,
        width: 400,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
  };

  it('rows carry their kind minimum height and the stack scrolls', () => {
    renderStack();
    const r1 = document.querySelector('[data-row-id="r1"]')!;
    // The wrapper around the panel carries the minimum; the scrolling
    // column is its parent.
    expect(r1.parentElement?.style.minHeight).toBe('180px');
    expect(r1.parentElement?.parentElement?.className).toContain(
      'overflow-y-auto',
    );
  });

  it('dragging a row legend onto another reorders on drop', () => {
    const onReorder = vi.fn();
    const { container } = renderStack({ onReorder });
    const r1 = document.querySelector('[data-row-id="r1"]')!;
    const r2 = document.querySelector('[data-row-id="r2"]')!;
    stubRect(r1, 0, 180);
    stubRect(r2, 180, 180);

    const handle = r1.querySelector('[data-reorder-handle]')!;
    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    });
    // Past the 4px threshold and over r2's LOWER half: the insertion line
    // shows at r2's bottom edge, and the drop reorders below it.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 300 });
    expect(
      container.querySelector('[data-insert-edge="bottom"]'),
    ).not.toBeNull();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 300 });
    expect(onReorder).toHaveBeenCalledWith('r1', 'r2', true);
  });

  it('a plain press never starts the drag (4px threshold)', () => {
    const onReorder = vi.fn();
    renderStack({ onReorder });
    const r1 = document.querySelector('[data-row-id="r1"]')!;
    stubRect(r1, 0, 180);
    const handle = r1.querySelector('[data-reorder-handle]')!;
    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 11, clientY: 12 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 11, clientY: 12 });
    expect(onReorder).not.toHaveBeenCalled();
  });

  it('the row buttons opt out of the drag surface', () => {
    const onReorder = vi.fn();
    renderStack({ onReorder });
    const r1 = document.querySelector('[data-row-id="r1"]')!;
    stubRect(r1, 0, 180);
    const expand = r1.querySelector('[aria-label]')!;
    // pointerdown on a button bubbles to the legend — the stack's
    // closest('button') guard must keep it from starting a drag.
    fireEvent.pointerDown(expand, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 300 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 300 });
    expect(onReorder).not.toHaveBeenCalled();
  });

  it('dropping on a row’s UPPER half inserts above it', () => {
    const onReorder = vi.fn();
    const { container } = renderStack({ onReorder });
    const r1 = document.querySelector('[data-row-id="r1"]')!;
    const r2 = document.querySelector('[data-row-id="r2"]')!;
    stubRect(r1, 0, 180);
    stubRect(r2, 180, 180);

    const handle = r1.querySelector('[data-reorder-handle]')!;
    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    });
    // Over r2's UPPER half (midpoint 270): the insertion line shows at r2's
    // top edge, and the drop reorders above it.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 200 });
    expect(
      container.querySelector('[data-insert-edge="top"]'),
    ).not.toBeNull();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 200 });
    expect(onReorder).toHaveBeenCalledWith('r1', 'r2', false);
  });

  it('pointercancel aborts the drag — no reorder, the cursor is restored', () => {
    const onReorder = vi.fn();
    renderStack({ onReorder });
    const r1 = document.querySelector('[data-row-id="r1"]')!;
    stubRect(r1, 0, 180);
    const handle = r1.querySelector('[data-reorder-handle]')!;
    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 300 });
    // The browser takes the gesture over: the drag aborts silently.
    fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(onReorder).not.toHaveBeenCalled();
    expect(document.body.style.cursor).toBe('');
  });

  it('focus mode has no reorder surfaces', () => {
    const { container } = renderStack({ expandedId: 'r1' });
    expect(container.querySelector('[data-reorder-handle]')).toBeNull();
  });
});

describe('legend alignment (CR-1-3)', () => {
  // valuesAtCursorTime returns values parallel to the SERIES array; the
  // legend must key them by channel id — a reordered or partial series
  // must never shift values onto the wrong channel's row.
  it('keys values by channel id even when the series order differs', () => {
    const a = seriesFor('ch-a', [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    const b = seriesFor('ch-b', [0, 2, 5, 7, 9, 11, 13, 15, 17, 19, 21]);
    renderStack({
      rows: [
        { id: 'r9', kind: 'numeric', channelIds: ['ch-a', 'ch-b'], collapsedChannelIds: [], folded: false },
      ],
      rowsData: {
        r9: {
          // Reversed relative to the row's channel order: position-based
          // alignment would swap the two legend values.
          series: [b[0], a[0]],
          status: 'ok',
          error: null,
          buckets: 11,
        },
      },
      pointerTime: 20_000,
      sourceRowId: 'r9',
    });
    const items = [...document.querySelectorAll('[data-row-id="r9"] li')];
    // Bucket idx 2 (20 s): alpha reads 20, beta reads 5.
    expect(items[0].textContent).toContain('20');
    expect(items[1].textContent).toContain('5');
  });

  it('reads a channel missing from the series as an em dash', () => {
    const a = seriesFor('ch-a', [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    renderStack({
      rows: [
        { id: 'r9', kind: 'numeric', channelIds: ['ch-a', 'ch-b'], collapsedChannelIds: [], folded: false },
      ],
      rowsData: {
        r9: { series: [a[0]], status: 'ok', error: null, buckets: 11 },
      },
      pointerTime: 20_000,
      sourceRowId: 'r9',
    });
    const items = [...document.querySelectorAll('[data-row-id="r9"] li')];
    expect(items[0].textContent).toContain('20');
    expect(items[1].textContent).toContain('—');
  });
});

describe('per-channel collapse (item 17)', () => {
  // A two-channel row with ch-b collapsed: the legend entry becomes a
  // dimmed pill (value hidden), the header counts "N/M", and the plot
  // receives the row's collapsed set (the query shape is unchanged —
  // the hiding is view-side).
  const ROW_2CH: Row = {
    id: 'r9',
    kind: 'numeric',
    channelIds: ['ch-a', 'ch-b'],
    collapsedChannelIds: ['ch-b'],
    folded: false,
  };
  const DATA_2CH: Record<string, RowData> = {
    r9: {
      series: [
        ...seriesFor('ch-a', [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]),
        ...seriesFor('ch-b', [0, 2, 5, 7, 9, 11, 13, 15, 17, 19, 21]),
      ],
      status: 'ok',
      error: null,
      buckets: 11,
    },
  };

  const render2ch = (
    overrides: Partial<Parameters<typeof RowStack>[0]> = {},
  ) =>
    renderStack({
      rows: [ROW_2CH],
      rowsData: DATA_2CH,
      pointerTime: 20_000,
      sourceRowId: 'r9',
      ...overrides,
    });

  it('dims the collapsed entry to a pill with its value hidden, and counts "N/M"', () => {
    render2ch();
    const row = document.querySelector<HTMLElement>('[data-row-id="r9"]')!;
    const items = [...row.querySelectorAll('li')];
    // The collapsed entry (ch-b) is a dimmed pill…
    expect(items[1].querySelector('.rounded-full')).not.toBeNull();
    // …carrying no value column; the visible channel keeps its cursor read.
    expect(items[1].querySelector('.font-mono')).toBeNull();
    expect(items[0].textContent).toContain('20');
    // The header counts the visible channels while any are collapsed.
    expect(row.textContent).toContain('1/2');
    // The expand-all control is present while any are collapsed.
    within(row).getByRole('button', { name: 'Expand all channels' });
  });

  it('shows the plain count and no expand-all control when nothing is collapsed', () => {
    render2ch({
      rows: [
        {
          id: 'r9',
          kind: 'numeric',
          channelIds: ['ch-a', 'ch-b'],
          collapsedChannelIds: [],
          folded: false,
        },
      ],
    });
    const row = document.querySelector<HTMLElement>('[data-row-id="r9"]')!;
    expect(row.textContent).toContain('2 channels');
    expect(
      within(row).queryByRole('button', { name: 'Expand all channels' }),
    ).toBeNull();
  });

  it('hands the plot the row’s collapsed set', () => {
    plotHiddenSeen.seen.length = 0;
    render2ch();
    // The stack passes the row's collapsedChannelIds through: the query
    // shape is unchanged, the plot hides the traces view-side.
    expect(plotHiddenSeen.seen[0]).toEqual(['ch-b']);
  });

  it('the toggles and expand-all dispatch with the row and channel', () => {
    const onToggleChannel = vi.fn();
    const onExpandAllChannels = vi.fn();
    render2ch({ onToggleChannel, onExpandAllChannels });
    const row = document.querySelector<HTMLElement>('[data-row-id="r9"]')!;
    fireEvent.click(
      within(row).getByRole('button', {
        name: 'Hide alpha (lbf) from the plot',
      }),
    );
    expect(onToggleChannel).toHaveBeenCalledWith('r9', 'ch-a');
    fireEvent.click(
      within(row).getByRole('button', { name: 'Show beta in the plot' }),
    );
    expect(onToggleChannel).toHaveBeenCalledWith('r9', 'ch-b');
    fireEvent.click(
      within(row).getByRole('button', { name: 'Expand all channels' }),
    );
    expect(onExpandAllChannels).toHaveBeenCalledWith('r9');
  });
});

describe('per-row manual collapse (item 18)', () => {
  const FOLDED_ROW: Row = {
    id: 'r1',
    kind: 'numeric',
    channelIds: ['ch-a'],
    collapsedChannelIds: [],
    folded: true,
  };

  /** Stub a row's geometry: the reorder hit-test reads getBoundingClientRect. */
  const stubRect = (el: Element, top: number, height: number) => {
    el.getBoundingClientRect = () =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: 400,
        width: 400,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
  };

  it('folds the row to a header strip — restore + ×, no focus button, no chart', () => {
    renderStack({ rows: [FOLDED_ROW, ROW_B] });
    const strip = document.querySelector<HTMLElement>('[data-row-id="r1"]')!;
    // The strip names the row (the focus strips' look)…
    expect(strip.textContent).toContain('alpha (lbf)');
    // …carries the restore control and the ×…
    within(strip).getByLabelText('Expand alpha (lbf) from the strip');
    within(strip).getByLabelText('Remove this row from the plot');
    // …and NO focus button: focusing a collapsed row means restoring it
    // first (Mark's rule — the strip's restore is its own unfold glyph).
    expect(
      within(strip).queryByLabelText('Expand alpha (lbf) to full height'),
    ).toBeNull();
    // The folded row gives up its chart; the remaining row keeps its share.
    expect(screen.getAllByTestId('plot-stub')).toHaveLength(1);
  });

  it('the fold flag SURVIVES focus cycles — independent of focus mode', () => {
    const element = (expandedId: string | null) => (
      <RowStack
        rows={[FOLDED_ROW, ROW_B]}
        channelsById={CHANNELS_BY_ID}
        rowsData={DATA}
        expandedId={expandedId}
        pointerTime={20_000}
        sourceRowId="r1"
        busy={false}
        dropActive={false}
        dropHover={false}
        hoverRowId={null}
        onCursor={() => {}}
        onToggleExpand={() => {}}
        onRemoveRow={() => {}}
        onZoomSettle={() => {}}
        onZoomInterim={() => {}}
        onRetryRow={() => {}}
        onToggleChannel={() => {}}
        onExpandAllChannels={() => {}}
        onToggleRowFold={() => {}}
        registerHandle={() => {}}
        onReorder={() => {}}
        onNavigatorInterim={() => {}}
        onNavigatorCommit={() => {}}
        tagsByRun={{}}
        selectedTagId={null}
        canTag={true}
        tagMode={false}
        onPlaceTag={() => {}}
        onSelectTag={() => {}}
        onEditTag={() => {}}
        onDeleteTag={() => {}}
      />
    );
    // Focus ANOTHER row: the folded row renders as a strip carrying the
    // restore control (no focus button — rule 2).
    const { rerender } = render(element('r2'));
    const foldedStrip = document.querySelector<HTMLElement>(
      '[data-row-id="r1"]',
    )!;
    within(foldedStrip).getByLabelText('Expand alpha (lbf) from the strip');
    expect(
      within(foldedStrip).queryByLabelText('Expand alpha (lbf) to full height'),
    ).toBeNull();
    // Exit focus: the manually collapsed row returns as a STRIP, not
    // full height (rule 1 — the flag is independent of focus).
    rerender(element(null));
    expect(screen.getAllByTestId('plot-stub')).toHaveLength(1);
    expect(
      screen.getByLabelText('Expand alpha (lbf) from the strip'),
    ).toBeDefined();
  });

  it('focus mode keeps the focus control on a NON-folded row’s strip', () => {
    renderStack({ expandedId: 'r1' });
    const strip = document.querySelector<HTMLElement>('[data-row-id="r2"]')!;
    within(strip).getByLabelText('Expand beta to full height');
    expect(
      within(strip).queryByLabelText('Expand beta from the strip'),
    ).toBeNull();
  });

  it('the folded strip is the row’s drag surface for reordering', () => {
    // Rule 4: strips remain drag-reorderable — the strip IS the handle
    // (the existing gesture accepts strips: the hit-test reads
    // [data-row-id], which the strip carries).
    const onReorder = vi.fn();
    renderStack({ rows: [FOLDED_ROW, ROW_B], onReorder });
    const strip = document.querySelector<HTMLElement>('[data-row-id="r1"]')!;
    const other = document.querySelector<HTMLElement>('[data-row-id="r2"]')!;
    expect(strip.getAttribute('data-reorder-handle')).toBe('true');
    stubRect(strip, 0, 36);
    stubRect(other, 36, 180);

    fireEvent.pointerDown(strip, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    });
    // Past the threshold and over r2's LOWER half: the drop reorders
    // below it — the strip dragged like any row.
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 150 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 150 });
    expect(onReorder).toHaveBeenCalledWith('r1', 'r2', true);
  });

  it('the header’s fold control dispatches with the row', () => {
    const onToggleRowFold = vi.fn();
    renderStack({ onToggleRowFold });
    const r1 = document.querySelector<HTMLElement>('[data-row-id="r1"]')!;
    fireEvent.click(
      within(r1).getByRole('button', {
        name: 'Collapse this row to a header strip',
      }),
    );
    expect(onToggleRowFold).toHaveBeenCalledWith('r1');
  });
});
