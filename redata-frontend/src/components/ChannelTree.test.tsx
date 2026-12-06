import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ChannelTree,
  type ChannelLoadState,
  type TreeSelection,
} from './ChannelTree';
import type { PlotChannel } from '@/api/timeseries';
import type { ChannelRow } from './ChannelTree';

const runs = [
  { id: 'r1', name: 'Static Fire #7' },
  { id: 'r2', name: 'Hot Fire #12' },
];

const row = (id: string, name: string, unit: string | null): ChannelRow => ({
  id,
  name,
  unit,
  sourceColumn: unit ? `${name} [${unit}]` : name,
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
});

const THRUST = row('ch-thrust', 'thrust', 'lbf');
const EGO = row('ch-ego', 'ego', null);

interface Harness {
  onSelect: ReturnType<typeof vi.fn>;
  onToggleExpand: ReturnType<typeof vi.fn>;
  onAddToPlot: ReturnType<typeof vi.fn>;
  onFilterChange: ReturnType<typeof vi.fn>;
  onDragStart: ReturnType<typeof vi.fn>;
}

function harness(
  over: {
    channelsByRun?: Record<string, ChannelLoadState>;
    expandedRuns?: Record<string, boolean>;
    filter?: string;
    selection?: TreeSelection | null;
    plottedChannelIds?: Set<string>;
  } = {},
) {
  const cb: Harness = {
    onSelect: vi.fn(),
    onToggleExpand: vi.fn(),
    onAddToPlot: vi.fn(),
    onFilterChange: vi.fn(),
    onDragStart: vi.fn(),
  };
  render(
    <ChannelTree
      runs={runs}
      filter={over.filter ?? ''}
      onFilterChange={cb.onFilterChange}
      expandedRuns={over.expandedRuns ?? {}}
      channelsByRun={
        over.channelsByRun ?? {
          r1: { loading: false, channels: [THRUST, EGO] },
        }
      }
      selection={over.selection ?? null}
      plottedChannelIds={over.plottedChannelIds ?? new Set()}
      onSelect={cb.onSelect}
      onToggleExpand={cb.onToggleExpand}
      onAddToPlot={cb.onAddToPlot}
      onDragStart={cb.onDragStart}
    />,
  );
  return cb;
}

/** Every onSelect call's kind — the bubbling regression guard reads this. */
function selectedKinds(cb: Harness): string[] {
  return cb.onSelect.mock.calls.map(([sel]) => (sel as TreeSelection).kind);
}

describe('ChannelTree', () => {
  it('lists runs and keeps channels unfetched until expand', () => {
    harness();
    expect(
      screen.getByRole('treeitem', { name: 'Static Fire #7' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: 'Hot Fire #12' }),
    ).toBeInTheDocument();
    // r2 is collapsed and unloaded: no channel rows anywhere yet.
    expect(screen.queryAllByRole('treeitem', { name: /thrust/ })).toHaveLength(
      0,
    );
  });

  it('shows the loading row while an expanded run is fetching', () => {
    harness({
      expandedRuns: { r2: true },
      channelsByRun: { r2: { loading: true } },
    });
    expect(screen.getByText('Loading channels…')).toBeInTheDocument();
  });

  it('shows a dim "no channels" leaf for an expanded run with none', () => {
    harness({
      expandedRuns: { r2: true },
      channelsByRun: { r2: { loading: false, channels: [] } },
    });
    expect(screen.getByText('no channels')).toBeInTheDocument();
  });

  it('renders channel names, units and row counts in the accessible name', () => {
    harness({ expandedRuns: { r1: true } });
    expect(
      screen.getByRole('treeitem', { name: 'thrust (lbf) 600 rows' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: 'ego 600 rows' }),
    ).toBeInTheDocument();
  });

  it('selecting a channel never selects its run (bubbling regression)', async () => {
    const user = userEvent.setup();
    const cb = harness({ expandedRuns: { r1: true } });
    await user.click(
      screen.getByRole('treeitem', { name: 'thrust (lbf) 600 rows' }),
    );
    expect(selectedKinds(cb).length).toBeGreaterThan(0);
    expect(selectedKinds(cb)).not.toContain('run');
    expect(cb.onSelect).toHaveBeenCalledWith({
      kind: 'channel',
      channel: expect.objectContaining({
        id: 'ch-thrust',
        runId: 'r1',
        runName: 'Static Fire #7',
      }),
    });
  });

  it('selecting a run row selects the run', async () => {
    const user = userEvent.setup();
    const cb = harness({ expandedRuns: { r1: true } });
    await user.click(screen.getByRole('treeitem', { name: 'Static Fire #7' }));
    expect(selectedKinds(cb)).not.toContain('channel');
    expect(cb.onSelect).toHaveBeenCalledWith({ kind: 'run', id: 'r1' });
  });

  it('Enter on a focused channel adds it to the plot; Enter on a run toggles expand', async () => {
    const user = userEvent.setup();
    const cb = harness({ expandedRuns: { r1: true } });

    const thrust = screen.getByRole('treeitem', {
      name: 'thrust (lbf) 600 rows',
    });
    await user.click(thrust);
    await user.keyboard('{Enter}');
    expect(cb.onAddToPlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ch-thrust', runName: 'Static Fire #7' }),
    );

    await user.click(screen.getByRole('treeitem', { name: 'Static Fire #7' }));
    await user.keyboard('{Enter}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith('r1');
  });

  it('Space activates on keyup (native-button parity)', async () => {
    const user = userEvent.setup();
    const cb = harness({ expandedRuns: { r1: true } });
    await user.click(screen.getByRole('treeitem', { name: 'ego 600 rows' }));
    await user.keyboard(' ');
    expect(cb.onAddToPlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ch-ego' }),
    );
  });

  it('ArrowRight expands a collapsed run', async () => {
    const user = userEvent.setup();
    const cb = harness();
    await user.click(screen.getByRole('treeitem', { name: 'Hot Fire #12' }));
    await user.keyboard('{ArrowRight}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith('r2');
  });

  it('ArrowLeft on a channel moves focus and selection to its run', async () => {
    const user = userEvent.setup();
    const cb = harness({ expandedRuns: { r1: true } });
    await user.click(screen.getByRole('treeitem', { name: 'ego 600 rows' }));
    await user.keyboard('{ArrowLeft}');
    const calls = cb.onSelect.mock.calls;
    const last = calls[calls.length - 1]?.[0] as TreeSelection;
    expect(last).toEqual({ kind: 'run', id: 'r1' });
    expect(document.activeElement).toBe(
      screen.getByRole('treeitem', { name: 'Static Fire #7' }),
    );
  });

  it('ArrowDown moves focus and selection to the next node', async () => {
    const user = userEvent.setup();
    const cb = harness({ expandedRuns: { r1: true } });
    await user.click(screen.getByRole('treeitem', { name: 'Static Fire #7' }));
    await user.keyboard('{ArrowDown}');
    const calls = cb.onSelect.mock.calls;
    const last = calls[calls.length - 1]?.[0] as TreeSelection;
    expect(last.kind).toBe('channel');
    expect(document.activeElement).toBe(
      screen.getByRole('treeitem', { name: 'thrust (lbf) 600 rows' }),
    );
  });

  it('filters loaded nodes client-side and reports no matches', async () => {
    harness({ expandedRuns: { r1: true }, filter: 'thr' });
    expect(
      screen.getByRole('treeitem', { name: 'thrust (lbf) 600 rows' }),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole('treeitem', { name: /ego/ })).toHaveLength(0);

    harness({ expandedRuns: { r1: true }, filter: 'zzz-no-match' });
    expect(screen.getByText('No matches.')).toBeInTheDocument();
  });

  it('exposes exactly one Tab stop (roving tabindex)', () => {
    harness({ expandedRuns: { r1: true } });
    const stops = document.querySelectorAll('[role="treeitem"][tabindex="0"]');
    expect(stops).toHaveLength(1);
  });

  it('marks plotted channels with a check and sr-only text, hiding the + button', () => {
    harness({
      expandedRuns: { r1: true },
      plottedChannelIds: new Set(['ch-thrust']),
    });
    expect(
      screen.getByRole('button', { name: 'Add ego to plot' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Add thrust to plot' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('plotted')).toBeInTheDocument();
  });

  it('attaches run identity to drag-start payloads', () => {
    const cb = harness({ expandedRuns: { r1: true } });
    const grip = screen.getByRole('button', { name: 'Drag thrust to plot' });
    fireEvent.pointerDown(grip, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    expect(cb.onDragStart).toHaveBeenCalled();
    const [payload] = cb.onDragStart.mock.calls[0] as [PlotChannel, unknown];
    expect(payload).toMatchObject({
      id: 'ch-thrust',
      runId: 'r1',
      runName: 'Static Fire #7',
    });
  });
});
