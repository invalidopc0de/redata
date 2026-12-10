import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ExploreInspector } from './ExploreInspector';
import type { TreeChannel } from './ChannelTree';

// A real tree selection carries the catalog row's hierarchy fields (the
// inspector reads only the PlotChannel subset — TreeChannel is the superset
// the tree actually hands it).
const CHANNEL: TreeChannel = {
  id: 'ch-thrust',
  name: 'thrust',
  qualifiedName: 'thrust',
  stream: { id: 'stream-1', label: '' },
  unit: 'lbf',
  sourceColumn: 'thrust [lbf]',
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
  runId: 'run-1',
  runName: 'Static Fire #7',
};

function harness(
  over: {
    selection?: Parameters<typeof ExploreInspector>[0]['selection'];
    plottedIds?: Set<string>;
    tags?: Parameters<typeof ExploreInspector>[0]['tags'];
    selectedTagId?: string | null;
    onJumpToTag?: ReturnType<typeof vi.fn>;
    onEditTag?: ReturnType<typeof vi.fn>;
    onDeleteTag?: ReturnType<typeof vi.fn>;
    tagsReadOnly?: boolean;
  } = {},
) {
  const onAddToPlot = vi.fn();
  const onRemoveFromPlot = vi.fn();
  const onToggleCollapsed = vi.fn();
  const onJumpToTag = over.onJumpToTag ?? vi.fn();
  const onEditTag = over.onEditTag ?? vi.fn();
  const onDeleteTag = over.onDeleteTag ?? vi.fn();
  render(
    <MemoryRouter>
      <ExploreInspector
        open
        width={300}
        selection={
          over.selection === undefined
            ? { kind: 'channel', channel: CHANNEL }
            : over.selection
        }
        plottedIds={over.plottedIds ?? new Set()}
        onAddToPlot={onAddToPlot}
        onRemoveFromPlot={onRemoveFromPlot}
        onToggleCollapsed={onToggleCollapsed}
        tags={over.tags ?? []}
        selectedTagId={over.selectedTagId ?? null}
        onJumpToTag={onJumpToTag}
        onEditTag={onEditTag}
        onDeleteTag={onDeleteTag}
        tagsReadOnly={over.tagsReadOnly ?? false}
      />
    </MemoryRouter>,
  );
  return {
    onAddToPlot,
    onRemoveFromPlot,
    onToggleCollapsed,
    onJumpToTag,
    onEditTag,
    onDeleteTag,
  };
}

describe('ExploreInspector (channel view)', () => {
  it('shows the placeholder with no selection', () => {
    harness({ selection: null });
    expect(
      screen.getByText('Select a run or channel to inspect.'),
    ).toBeInTheDocument();
  });

  it('shows the channel’s catalog details and its run link', () => {
    harness();
    expect(
      screen.getByRole('heading', { name: 'thrust (lbf)' }),
    ).toBeInTheDocument();
    expect(screen.getByText('thrust [lbf]')).toBeInTheDocument(); // source column
    expect(screen.getByText('00:00:00 → 00:09:59 UTC')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Static Fire #7' });
    expect(link).toHaveAttribute('href', '/run/run-1');
  });

  it('offers Add to plot for an unplotted channel', async () => {
    const user = userEvent.setup();
    const { onAddToPlot } = harness();
    await user.click(screen.getByRole('button', { name: 'Add to plot' }));
    expect(onAddToPlot).toHaveBeenCalledWith(CHANNEL);
  });

  it('flips to Plotted + Remove from plot for a plotted channel', async () => {
    const user = userEvent.setup();
    const { onRemoveFromPlot } = harness({
      plottedIds: new Set(['ch-thrust']),
    });
    expect(screen.getByText('Plotted')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove from plot' }));
    expect(onRemoveFromPlot).toHaveBeenCalledWith('ch-thrust');
  });
});
