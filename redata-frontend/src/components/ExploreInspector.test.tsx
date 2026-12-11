import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ExploreInspector, type OffensesView } from './ExploreInspector';
import type { TreeChannel } from './ChannelTree';
import { offenseSpanKey, type OffenseSpanView } from '@/api/offenses';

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
  valueType: 'double',
  metadata: '{}',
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
    tagsUnavailable?: boolean;
    offenses?: Parameters<typeof ExploreInspector>[0]['offenses'];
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
        tagsUnavailable={over.tagsUnavailable ?? false}
        offenses={over.offenses ?? null}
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

  it('shows the channel’s recorded Iceberg type', () => {
    harness();
    expect(screen.getByText('Type')).toBeInTheDocument();
    expect(screen.getByText('double')).toBeInTheDocument();
  });

  it('shows a dash for a channel whose type was never recorded', () => {
    harness({
      selection: { kind: 'channel', channel: { ...CHANNEL, valueType: null } },
    });
    // The fixture's row count renders, so the dash is the Type row's:
    // "not recorded" (legacy channels) degrades to the float-era display.
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('shows the enum label map for a channel that declares one', () => {
    harness({
      selection: {
        kind: 'channel',
        channel: {
          ...CHANNEL,
          metadata: '{"enum_map":{"0":"PAD_HOLD","1":"IGNITION"}}',
        },
      },
    });
    expect(screen.getByText('Enum map')).toBeInTheDocument();
    expect(screen.getByText('0=PAD_HOLD, 1=IGNITION')).toBeInTheDocument();
  });

  it('shows no enum row for a channel that declares none', () => {
    // The catalog's floor: "{}" (or no metadata at all — snapshot rows
    // predate the field) reads as "declares none", not as an empty row.
    harness({
      selection: { kind: 'channel', channel: { ...CHANNEL, metadata: '{}' } },
    });
    expect(screen.queryByText('Enum map')).not.toBeInTheDocument();
  });

  it('reads malformed metadata as none rather than crashing', () => {
    harness({
      selection: {
        kind: 'channel',
        channel: { ...CHANNEL, metadata: '{not json' },
      },
    });
    expect(screen.queryByText('Enum map')).not.toBeInTheDocument();
    // The rest of the inspector still renders.
    expect(
      screen.getByRole('heading', { name: /^thrust/ }),
    ).toBeInTheDocument();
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

describe('ExploreInspector (Tags section)', () => {
  it('says "No tags yet." for a run without tags', () => {
    harness({ tags: [] });
    expect(screen.getByText('No tags yet.')).toBeInTheDocument();
  });

  it('says the run-specific replay message for a run the replay never captured', () => {
    // A run added during a seeded session has no tag feed (D3's freeze
    // letter holds) — "No tags yet." would be a quiet lie (CR-ann-7).
    harness({ tags: [], tagsUnavailable: true });
    expect(
      screen.getByText(
        "This run is not part of the snapshot — a replay shows the captured runs' tags only.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('No tags yet.')).not.toBeInTheDocument();
  });
});

// Amendment A3: the inspector's Offenses section — the merged spans, the
// per-row clear/restore, the section toggle, and the restore-all footer.
describe('ExploreInspector (Offenses section)', () => {
  const SPAN_A: OffenseSpanView = {
    channel: 'thrust',
    from: '2026-12-01T00:05:00.000000Z',
    to: '2026-12-01T00:05:10.000000Z',
    count: 1,
    reviewId: 'r1',
    reviewName: 'post-flight',
    verification: 'structural',
    checkName: 'NeverAbove(thrust, 120)',
    params: '{}',
    runId: 'run-1',
  };
  const SPAN_B: OffenseSpanView = {
    ...SPAN_A,
    channel: 'voltage',
    from: '2026-12-01T00:08:14.000000Z',
    to: null,
    checkName: 'InRange(voltage, 22..29)',
  };

  function offensesView(over: Partial<OffensesView> = {}): OffensesView {
    return {
      spans: [SPAN_A, SPAN_B],
      clearedKeys: new Set(),
      bandsHidden: false,
      onToggleBands: vi.fn(),
      onClearSpan: vi.fn(),
      onRestoreSpan: vi.fn(),
      onRestoreAll: vi.fn(),
      ...over,
    };
  }

  it('lists the merged spans with time, channel, and check, and the review provenance', () => {
    harness({ offenses: offensesView() });
    expect(screen.getByTestId('offense-list')).toBeInTheDocument();
    expect(screen.getByText(/Offenses \(2\)/)).toBeInTheDocument();
    expect(screen.getByText('review: post-flight')).toBeInTheDocument();
    // The span's label: a range for SPAN_A, a lone instant for SPAN_B.
    expect(screen.getByText('00:05:00 → 00:05:10')).toBeInTheDocument();
    expect(screen.getByText('00:08:14')).toBeInTheDocument();
    expect(screen.getByText('voltage')).toBeInTheDocument();
    expect(
      screen.getByText('NeverAbove(thrust, 120)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('InRange(voltage, 22..29)'),
    ).toBeInTheDocument();
  });

  it('carries the merged count on a multi-anchor span', () => {
    harness({
      offenses: offensesView({
        spans: [{ ...SPAN_A, count: 23 }],
      }),
    });
    expect(
      screen.getByText('00:05:00 → 00:05:10 · 23 offenses'),
    ).toBeInTheDocument();
  });

  it('clear hands the span to onClearSpan', async () => {
    const user = userEvent.setup();
    const onClearSpan = vi.fn();
    harness({ offenses: offensesView({ onClearSpan }) });
    const clears = screen.getAllByRole('button', { name: /^Clear offense/ });
    await user.click(clears[0]!);
    expect(onClearSpan).toHaveBeenCalledWith(SPAN_A);
  });

  it('the toggle is a switch that hands the click to onToggleBands', async () => {
    const user = userEvent.setup();
    const onToggleBands = vi.fn();
    harness({ offenses: offensesView({ onToggleBands }) });
    const toggle = screen.getByRole('switch', {
      name: /Show offense bands/,
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(onToggleBands).toHaveBeenCalled();
  });

  it('a hidden-bands switch reads unchecked', () => {
    harness({ offenses: offensesView({ bandsHidden: true }) });
    expect(
      screen.getByRole('switch', { name: /Show offense bands/ }),
    ).toHaveAttribute('aria-checked', 'false');
  });

  it('a cleared span dims and offers restore', async () => {
    const user = userEvent.setup();
    const onRestoreSpan = vi.fn();
    harness({
      offenses: offensesView({
        clearedKeys: new Set([offenseSpanKey(SPAN_A)]),
        onRestoreSpan,
      }),
    });
    // Only SPAN_A is cleared: one restore button, no clear for it.
    const restore = screen.getByRole('button', { name: 'restore' });
    expect(
      screen.queryAllByRole('button', { name: /^Clear offense/ }),
    ).toHaveLength(1); // only SPAN_B's clear remains
    await user.click(restore);
    expect(onRestoreSpan).toHaveBeenCalledWith(SPAN_A);
  });

  it('the footer counts the cleared spans and restores all', async () => {
    const user = userEvent.setup();
    const onRestoreAll = vi.fn();
    harness({
      offenses: offensesView({
        clearedKeys: new Set([
          offenseSpanKey(SPAN_A),
          offenseSpanKey(SPAN_B),
        ]),
        onRestoreAll,
      }),
    });
    const footer = screen.getByRole('button', {
      name: /Restore all cleared \(2\)/,
    });
    expect(
      screen.getByText(/clearing hides the band; the check keeps its offense/),
    ).toBeInTheDocument();
    await user.click(footer);
    expect(onRestoreAll).toHaveBeenCalled();
  });

  it('no footer while nothing is cleared', () => {
    harness({ offenses: offensesView() });
    expect(
      screen.queryByRole('button', { name: /Restore all cleared/ }),
    ).not.toBeInTheDocument();
  });
});
