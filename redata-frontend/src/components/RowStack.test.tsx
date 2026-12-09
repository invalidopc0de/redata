import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { PlotChannel, SeriesResult } from '@/api/timeseries';
import RowStack from './RowStack';
import type { Row, RowData } from './rowModel';

// The chart itself is covered by TimeseriesPlot's suite (which pins a fake
// uPlot); here the stack's own logic — legend values at the shared cursor,
// focus mode's strips, the empty state, the drop highlight — is the subject,
// so the chart is stubbed out to a plain node.
vi.mock('./TimeseriesPlot', () => ({
  default: () => <div data-testid="plot-stub" />,
}));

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

const ROW_A: Row = { id: 'r1', kind: 'numeric', channelIds: ['ch-a'] };
const ROW_B: Row = { id: 'r2', kind: 'numeric', channelIds: ['ch-b'] };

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
      cursorTime={20_000}
      sourceRowId="r1"
      busy={false}
      dropActive={false}
      hoverRowId={null}
      onCursor={() => {}}
      onToggleExpand={() => {}}
      onRemoveRow={() => {}}
      onZoomSettle={() => {}}
      registerHandle={() => {}}
      onReorder={() => {}}
      {...overrides}
    />,
  );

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
    renderStack({ cursorTime: null, sourceRowId: null });
    const legends = [...document.querySelectorAll('[data-row-id]')];
    expect(legends[0].textContent).toContain('—');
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

  it('lights the row under a dragged channel', () => {
    renderStack({ dropActive: true, hoverRowId: 'r2' });
    const stack = document.querySelector('[data-dropping]');
    expect(stack?.getAttribute('data-dropping')).toBe('over');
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

  it('focus mode has no reorder surfaces', () => {
    const { container } = renderStack({ expandedId: 'r1' });
    expect(container.querySelector('[data-reorder-handle]')).toBeNull();
  });
});
