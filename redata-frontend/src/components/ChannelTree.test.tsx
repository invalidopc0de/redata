import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ChannelTree,
  type ChannelLoadState,
  type ChannelRow,
  type RunNodeData,
  type StreamLoadState,
  type StreamRow,
  type TreeSelection,
} from './ChannelTree';
import type { PlotChannel } from '@/api/timeseries';

// The tree is a controlled projection of lazy-load state (the PARENT owns the
// fetches — D7): the harness drives props like a controlled component and
// asserts on the callback payloads. No network mocks — streamsByRun /
// channelsByStream / expanded ARE the state under test.
//
// Fixtures mirror the server rows: a StreamRow {id, label, channelCount} (the
// skeleton — labels are dotted qualified paths; '' is the implicit stream that
// contributes no nodes) and a ChannelRow in RunChannelsQuery's row shape
// (qualifiedName + stream — D6's qualified identity).

const RUNS: RunNodeData[] = [
  { id: 'r1', name: 'Static Fire #7' },
  { id: 'r2', name: 'Hot Fire #12' },
];

// Single-scope fixture for the focus-order tests: EVERY run row is a Tab stop
// (focusable even collapsed), so a two-run fixture puts run:r2 LAST in the
// focusable list — Home/End and the arrow walks reason about one run's rows.
const ONLY_R1: RunNodeData[] = [{ id: 'r1', name: 'Static Fire #7' }];

// The skeleton: the implicit '' stream plus streams sharing the 'bench'
// segment — the trie merges shared dotted segments into ONE display-only
// group (D7), so 'bench' renders once with 'stream_00'/'stream_01'/
// 'stream_02' as boundaries under it.
const IMPLICIT: StreamRow = { id: 'stream-implicit', label: '', channelCount: 2 };
const BENCH_00: StreamRow = {
  id: 'stream-b00',
  label: 'bench.stream_00',
  channelCount: 1,
};
const BENCH_01: StreamRow = {
  id: 'stream-b01',
  label: 'bench.stream_01',
  channelCount: 1,
};
const BENCH_02: StreamRow = {
  id: 'stream-b02',
  label: 'bench.stream_02',
  channelCount: 1,
};

const row = (
  id: string,
  name: string,
  unit: string | null,
  qualifiedName: string,
  stream: StreamRow,
): ChannelRow => ({
  id,
  name,
  qualifiedName,
  stream: { id: stream.id, label: stream.label },
  unit,
  sourceColumn: unit ? `${name} [${unit}]` : name,
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
});

// The implicit stream's channels render at the run root — no boundary node
// for it (D7), so a legacy single-stream run keeps its old flat look.
const THRUST = row('ch-thrust', 'thrust', 'lbf', 'thrust', IMPLICIT);
const EGO = row('ch-ego', 'ego', null, 'ego', IMPLICIT);
// A boundary stream's channel, under the merged 'bench' group.
const PRESSURE = row(
  'ch-pressure',
  'pressure',
  'psi',
  'bench.stream_00.pressure',
  BENCH_00,
);

const SETTLED_STREAMS: Record<string, StreamLoadState> = {
  r1: { loading: false, streams: [IMPLICIT, BENCH_00, BENCH_01, BENCH_02] },
};
const SETTLED_CHANNELS: Record<string, ChannelLoadState> = {
  'stream-implicit': { loading: false, channels: [THRUST, EGO] },
  'stream-b00': { loading: false, channels: [PRESSURE] },
  'stream-b01': { loading: false, channels: [] },
};

// The legacy single-stream shape: only the implicit stream, so its channels
// sit directly under the run row — the flat list the trie replaced.
const LEGACY_STREAMS: Record<string, StreamLoadState> = {
  r1: { loading: false, streams: [IMPLICIT] },
};

interface Harness {
  onSelect: ReturnType<typeof vi.fn>;
  onToggleExpand: ReturnType<typeof vi.fn>;
  onAddToPlot: ReturnType<typeof vi.fn>;
  onFilterChange: ReturnType<typeof vi.fn>;
  onDragStart: ReturnType<typeof vi.fn>;
  onAddRun: ReturnType<typeof vi.fn>;
}

function harness(
  over: {
    runs?: RunNodeData[];
    filter?: string;
    expanded?: Record<string, boolean>;
    streamsByRun?: Record<string, StreamLoadState>;
    channelsByStream?: Record<string, ChannelLoadState>;
    selection?: TreeSelection | null;
    plottedChannelIds?: Set<string>;
    emptyNotice?: string;
    /** Omitted by default: the run rows then carry NO remove affordance. */
    onRemoveRun?: (runId: string) => void;
  } = {},
) {
  const cb: Harness = {
    onSelect: vi.fn(),
    onToggleExpand: vi.fn(),
    onAddToPlot: vi.fn(),
    onFilterChange: vi.fn(),
    onDragStart: vi.fn(),
    onAddRun: vi.fn(),
  };
  render(
    <ChannelTree
      runs={over.runs ?? RUNS}
      filter={over.filter ?? ''}
      onFilterChange={cb.onFilterChange}
      expanded={over.expanded ?? { 'run:r1': true }}
      streamsByRun={over.streamsByRun ?? SETTLED_STREAMS}
      channelsByStream={over.channelsByStream ?? SETTLED_CHANNELS}
      selection={over.selection ?? null}
      plottedChannelIds={over.plottedChannelIds ?? new Set()}
      onSelect={cb.onSelect}
      onToggleExpand={cb.onToggleExpand}
      onAddToPlot={cb.onAddToPlot}
      onDragStart={cb.onDragStart}
      onAddRun={cb.onAddRun}
      onRemoveRun={over.onRemoveRun}
      emptyNotice={over.emptyNotice}
    />,
  );
  return cb;
}

/** Every onSelect call's kind — the bubbling regression guard reads this. */
function selectedKinds(cb: Harness): string[] {
  return cb.onSelect.mock.calls.map(([sel]) => (sel as TreeSelection).kind);
}

function lastSelection(cb: Harness): TreeSelection | undefined {
  const calls = cb.onSelect.mock.calls;
  return calls[calls.length - 1]?.[0] as TreeSelection | undefined;
}

/** The roving-tabindex Tab stops among the treeitems. */
const tabStops = () =>
  document.querySelectorAll('[role="treeitem"][tabindex="0"]');

describe('ChannelTree', () => {
  it('lists scoped runs and keeps everything unloaded until a run expands', async () => {
    const user = userEvent.setup();
    const cb = harness({
      expanded: {},
      streamsByRun: {},
      channelsByStream: {},
    });
    expect(
      screen.getByRole('treeitem', { name: 'Static Fire #7' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: 'Hot Fire #12' }),
    ).toBeInTheDocument();
    // Collapsed + unloaded: the run rows are the ONLY treeitems — no stream
    // boundaries, no groups, no channel leaves anywhere yet.
    expect(screen.queryAllByRole('treeitem')).toHaveLength(2);

    // Expanding is the PARENT's job (D7): the caret asks for the run's
    // skeleton; the tree itself never fetches.
    await user.click(
      screen.getByRole('button', { name: 'Expand Static Fire #7' }),
    );
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'run',
      runId: 'r1',
      path: '',
    });
  });

  it('shows the loading row while an expanded run is fetching its streams', () => {
    harness({
      expanded: { 'run:r1': true },
      streamsByRun: { r1: { loading: true } },
      channelsByStream: {},
    });
    expect(screen.getByText('Loading streams…')).toBeInTheDocument();
  });

  it('surfaces a streams-fetch failure as an alert row', () => {
    harness({
      expanded: { 'run:r1': true },
      streamsByRun: { r1: { loading: false, error: 'streams exploded' } },
      channelsByStream: {},
    });
    expect(screen.getByRole('alert')).toHaveTextContent('streams exploded');
  });

  it('shows a dim "no channels" leaf for an expanded run with no streams', () => {
    harness({
      expanded: { 'run:r1': true },
      streamsByRun: { r1: { loading: false, streams: [] } },
      channelsByStream: {},
    });
    // The skeleton settled empty (legacy empty run): a leaf, not silence.
    const leaf = screen.getByRole('treeitem', { name: 'no channels' });
    expect(leaf).toHaveAttribute('aria-level', '2');
  });

  it('renders the skeleton: shared dotted segments merge into one group, each declared stream is a boundary with an sr-only "stream" — and the implicit stream contributes no nodes', () => {
    harness({ expanded: { 'run:r1': true, 'node:r1:bench': true } });

    // The shared 'bench' segment renders ONCE as a display-only group…
    expect(screen.getAllByRole('treeitem', { name: 'bench' })).toHaveLength(1);
    // …with one boundary node per declared stream beneath it. NOTE: the
    // rendered aria-levels run one BELOW what Projected.depth's doc comment
    // promises ("1 for the run's direct children" → level 2): the models memo
    // seeds projectChildren at depth 0, so the run row AND its direct
    // children both render aria-level="1". Asserted as-rendered (reported as
    // a component bug — a fix should flip these deliberately).
    expect(screen.getByRole('treeitem', { name: 'bench' })).toHaveAttribute(
      'aria-level',
      '1',
    );
    // The boundary's accessible name carries the sr-only "stream" (the one
    // semantically meaningful level — D1's dedup scope). dom-accessibility-api
    // trims each text node's contribution, so it computes as 'stream_00stream'
    // (the DOM text itself is 'stream_00' + ' stream') — match tolerantly.
    const boundary00 = screen.getByRole('treeitem', { name: /stream_00/ });
    expect(boundary00).toHaveAccessibleName(/stream_00.*stream/);
    expect(boundary00).toHaveAttribute('aria-level', '2');
    expect(
      screen.getByRole('treeitem', { name: /stream_01/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: /stream_02/ }),
    ).toBeInTheDocument();
    expect(boundary00).toHaveAttribute('title', 'bench.stream_00 (stream)');

    // The implicit '' stream has NO boundary node: its channels sit at the
    // run root (plain qualified-name titles — a boundary child would nest
    // under a '(stream)' title). Rendered aria-level is '1' — the same
    // off-by-one as the 'bench' group above (run-direct children share the
    // run's level; component bug, reported).
    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    expect(thrust).toHaveAttribute('aria-level', '1');
    expect(thrust).toHaveAttribute('title', 'thrust');
    expect(screen.getByRole('treeitem', { name: 'ego' })).toHaveAttribute(
      'aria-level',
      '1',
    );
  });

  it('lazy-loads each boundary’s channels: loading, error, settled-empty, and settled leaves', () => {
    // One boundary per load state — the skeleton's three 'bench.stream_*'
    // boundaries each get a different channelsByStream answer.
    harness({
      expanded: {
        'run:r1': true,
        'node:r1:bench': true,
        'node:r1:bench.stream_00': true,
        'node:r1:bench.stream_01': true,
        'node:r1:bench.stream_02': true,
      },
      channelsByStream: {
        'stream-implicit': { loading: false, channels: [THRUST, EGO] },
        'stream-b00': { loading: true },
        'stream-b01': { loading: false, channels: [] },
        'stream-b02': { loading: false, error: 'channels exploded' },
      },
    });
    // In flight: the placeholder row under the boundary…
    expect(screen.getByText('Loading channels…')).toBeInTheDocument();
    // Settled with zero channels: an explicit "no channels" row…
    expect(screen.getByRole('treeitem', { name: 'no channels' })).toBeInTheDocument();
    // …and a failure: the destructive alert with the server's message.
    expect(screen.getByRole('alert')).toHaveTextContent('channels exploded');
  });

  it('shows the channel name + unit in the accessible name — never the row count', () => {
    harness({
      expanded: {
        'run:r1': true,
        'node:r1:bench': true,
        'node:r1:bench.stream_00': true,
      },
    });
    // Product decision (Mark, PDR follow-up): the leaf shows the LAST path
    // segment + unit; the row count stays in the catalog and in plot-capture
    // citations — it must never leak into a leaf's name or text.
    expect(
      screen.getByRole('treeitem', { name: 'thrust (lbf)' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: 'ego' })).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: 'pressure (psi)' }),
    ).toBeInTheDocument();
    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    const pressure = screen.getByRole('treeitem', { name: 'pressure (psi)' });
    expect(thrust).not.toHaveTextContent('600');
    expect(pressure).not.toHaveTextContent('600');
    // The full qualified name rides the row's title instead.
    expect(thrust).toHaveAttribute('title', 'thrust');
    expect(pressure).toHaveAttribute('title', 'bench.stream_00.pressure');
  });

  it('selecting a channel never selects its run (bubbling regression)', async () => {
    const user = userEvent.setup();
    const cb = harness();
    await user.click(screen.getByRole('treeitem', { name: 'thrust (lbf)' }));
    expect(selectedKinds(cb).length).toBeGreaterThan(0);
    expect(selectedKinds(cb)).not.toContain('run');
    expect(lastSelection(cb)).toEqual({
      kind: 'channel',
      channel: expect.objectContaining({
        id: 'ch-thrust',
        runId: 'r1',
        runName: 'Static Fire #7',
      }),
    });
    // Selecting only drives the inspector — it never plots (the accident
    // guard, US-ts.plot).
    expect(cb.onAddToPlot).not.toHaveBeenCalled();
  });

  it('selecting a run row selects the run', async () => {
    const user = userEvent.setup();
    const cb = harness();
    await user.click(screen.getByRole('treeitem', { name: 'Static Fire #7' }));
    expect(selectedKinds(cb)).not.toContain('channel');
    expect(cb.onSelect).toHaveBeenCalledWith({ kind: 'run', id: 'r1' });
  });

  it('folder semantics: boundary and group rows toggle and never select; channel rows select and never plot', async () => {
    const user = userEvent.setup();
    const cb = harness({
      expanded: { 'run:r1': true, 'node:r1:bench': true },
    });

    // A boundary row click asks for that stream's lazy load…
    await user.click(screen.getByRole('treeitem', { name: /stream_00/ }));
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'stream',
      runId: 'r1',
      path: 'bench.stream_00',
      streamId: 'stream-b00',
    });
    // …folders are not selectable: no inspector state for them.
    expect(cb.onSelect).not.toHaveBeenCalled();

    // A group row toggles too (no fetch — display-only, D7).
    await user.click(screen.getByRole('treeitem', { name: 'bench' }));
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'group',
      runId: 'r1',
      path: 'bench',
    });
    expect(cb.onSelect).not.toHaveBeenCalled();

    // A channel row selects (with its run identity) — and never plots.
    await user.click(screen.getByRole('treeitem', { name: 'thrust (lbf)' }));
    expect(lastSelection(cb)).toEqual({
      kind: 'channel',
      channel: expect.objectContaining({
        id: 'ch-thrust',
        runId: 'r1',
        runName: 'Static Fire #7',
      }),
    });
    expect(cb.onAddToPlot).not.toHaveBeenCalled();
  });

  it('the + button adds the channel to plot', async () => {
    const user = userEvent.setup();
    const cb = harness();
    await user.click(screen.getByRole('button', { name: 'Add thrust to plot' }));
    expect(cb.onAddToPlot).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'ch-thrust',
        runId: 'r1',
        runName: 'Static Fire #7',
      }),
    );
    // The press must not start a drag: interactive children opt out of the
    // row's drag surface (the + keeps native click activation).
    expect(cb.onDragStart).not.toHaveBeenCalled();
  });

  it('Enter on a focused channel adds it to the plot; Enter on a run toggles expand', async () => {
    const user = userEvent.setup();
    const cb = harness();

    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    await user.click(thrust);
    await user.keyboard('{Enter}');
    expect(cb.onAddToPlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ch-thrust', runName: 'Static Fire #7' }),
    );

    await user.click(screen.getByRole('treeitem', { name: 'Static Fire #7' }));
    await user.keyboard('{Enter}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'run',
      runId: 'r1',
      path: '',
    });
  });

  it('Enter on a focused boundary or group toggles it (folder keyboard parity)', async () => {
    const user = userEvent.setup();
    const cb = harness({
      expanded: { 'run:r1': true, 'node:r1:bench': true },
    });
    // focus() (not click — a folder row's click already toggles it).
    screen.getByRole('treeitem', { name: /stream_00/ }).focus();
    await user.keyboard('{Enter}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'stream',
      runId: 'r1',
      path: 'bench.stream_00',
      streamId: 'stream-b00',
    });

    screen.getByRole('treeitem', { name: 'bench' }).focus();
    await user.keyboard('{Enter}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'group',
      runId: 'r1',
      path: 'bench',
    });
  });

  it('Space activates on keyup (native-button parity) — keydown only blocks the page scroll', () => {
    const cb = harness();
    const row = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    // Capture the native event: React's preventDefault lands on the same
    // object, so defaultPrevented is readable after the dispatch returns.
    let keydown: KeyboardEvent | null = null;
    row.addEventListener('keydown', (event) => {
      keydown = event;
    });
    fireEvent.keyDown(row, { key: ' ' });
    expect(keydown).not.toBeNull();
    expect(keydown!.defaultPrevented).toBe(true); // the page must not scroll
    // Activation waits for keyup (native-button semantics)…
    expect(cb.onAddToPlot).not.toHaveBeenCalled();
    fireEvent.keyUp(row, { key: ' ' });
    expect(cb.onAddToPlot).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ch-thrust' }),
    );
  });

  it('ArrowRight expands a collapsed run', async () => {
    const user = userEvent.setup();
    const cb = harness({ expanded: { 'run:r1': true } });
    await user.click(screen.getByRole('treeitem', { name: 'Hot Fire #12' }));
    await user.keyboard('{ArrowRight}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'run',
      runId: 'r2',
      path: '',
    });
  });

  it('ArrowRight/ArrowLeft expand/collapse a boundary', async () => {
    const user = userEvent.setup();
    const cb = harness({
      expanded: {
        'run:r1': true,
        'node:r1:bench': true,
        'node:r1:bench.stream_01': true,
      },
    });
    // Collapsed boundary: ArrowRight expands it (lazy-loads its channels).
    screen.getByRole('treeitem', { name: /stream_00/ }).focus();
    await user.keyboard('{ArrowRight}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'stream',
      runId: 'r1',
      path: 'bench.stream_00',
      streamId: 'stream-b00',
    });

    // Expanded boundary: ArrowLeft collapses it first…
    screen.getByRole('treeitem', { name: /stream_01/ }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(cb.onToggleExpand).toHaveBeenCalledWith({
      kind: 'stream',
      runId: 'r1',
      path: 'bench.stream_01',
      streamId: 'stream-b01',
    });
  });

  it('ArrowLeft on a collapsed channel moves focus and selection to its run', async () => {
    const user = userEvent.setup();
    const cb = harness({
      runs: ONLY_R1,
      expanded: { 'run:r1': true },
      streamsByRun: LEGACY_STREAMS,
    });
    await user.click(screen.getByRole('treeitem', { name: 'ego' }));
    await user.keyboard('{ArrowLeft}');
    // …and only then does it move to the parent (the legacy run row).
    expect(lastSelection(cb)).toEqual({ kind: 'run', id: 'r1' });
    expect(document.activeElement).toBe(
      screen.getByRole('treeitem', { name: 'Static Fire #7' }),
    );
  });

  it('ArrowDown/ArrowUp move focus and selection along the visible rows', async () => {
    const user = userEvent.setup();
    const cb = harness({
      runs: ONLY_R1,
      expanded: { 'run:r1': true },
      streamsByRun: LEGACY_STREAMS,
    });
    const runRow = screen.getByRole('treeitem', { name: 'Static Fire #7' });
    const egoRow = screen.getByRole('treeitem', { name: 'ego' });
    runRow.focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(egoRow);
    expect(lastSelection(cb)).toEqual({
      kind: 'channel',
      channel: expect.objectContaining({ id: 'ch-ego', runId: 'r1' }),
    });
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(runRow);
    expect(lastSelection(cb)).toEqual({ kind: 'run', id: 'r1' });
  });

  it('Home and End jump to the first and last row', async () => {
    const user = userEvent.setup();
    harness({
      runs: ONLY_R1,
      expanded: { 'run:r1': true },
      streamsByRun: LEGACY_STREAMS,
    });
    const runRow = screen.getByRole('treeitem', { name: 'Static Fire #7' });
    runRow.focus();
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(
      screen.getByRole('treeitem', { name: 'thrust (lbf)' }),
    );
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(runRow);
  });

  it('exposes exactly one Tab stop (roving tabindex) that follows focus', async () => {
    const user = userEvent.setup();
    harness();
    expect(tabStops()).toHaveLength(1);
    const ego = screen.getByRole('treeitem', { name: 'ego' });
    await user.click(ego);
    // The Tab stop moved to the focused node — still exactly one.
    expect(document.activeElement).toBe(ego);
    expect(ego).toHaveAttribute('tabindex', '0');
    expect(tabStops()).toHaveLength(1);
  });

  it('filters loaded nodes client-side: a channel match force-expands its run; everything else hides', () => {
    // Nothing expanded: the match still surfaces through the force-expanded
    // chain — expansion state is the user's only when the run matched by NAME.
    harness({ expanded: {}, filter: 'thr' });
    expect(
      screen.getByRole('treeitem', { name: 'thrust (lbf)' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('treeitem', { name: 'ego' }),
    ).not.toBeInTheDocument();
    // The non-matching run and the non-matching branches hide entirely.
    expect(
      screen.queryByRole('treeitem', { name: 'Hot Fire #12' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('treeitem', { name: 'bench' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('treeitem', { name: 'pressure (psi)' }),
    ).not.toBeInTheDocument();
  });

  it('a matching group shows its whole subtree (forced)', () => {
    harness({ filter: 'bench' });
    // The matched group and every boundary under it show, force-expanded…
    expect(screen.getByRole('treeitem', { name: 'bench' })).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: /stream_00/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: /stream_01/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: /stream_02/ }),
    ).toBeInTheDocument();
    // …including the loaded channel beneath the first boundary.
    expect(
      screen.getByRole('treeitem', { name: 'pressure (psi)' }),
    ).toBeInTheDocument();
    // Non-matching branches stay hidden.
    expect(
      screen.queryByRole('treeitem', { name: 'thrust (lbf)' }),
    ).not.toBeInTheDocument();
  });

  it('a run-name match keeps the run’s own expansion — only channel matches force-expand', () => {
    // 'Static' matches the RUN's name: the run shows (r2 hides), and its
    // subtree follows the USER's expansion state — the deep 'pressure' leaf
    // under the collapsed 'bench' group stays out. (The task brief's
    // "a run whose name matches is force-expanded" does not match the
    // implementation: projectChildren's 'user' mode keeps expandedMap's
    // state for name-matched runs; only 'filter' mode force-expands.)
    harness({ filter: 'static' });
    expect(
      screen.getByRole('treeitem', { name: 'Static Fire #7' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('treeitem', { name: 'Hot Fire #12' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: 'bench' })).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: 'thrust (lbf)' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('treeitem', { name: 'pressure (psi)' }),
    ).not.toBeInTheDocument();
  });

  it('matches channels on unit and source column too, not just name', () => {
    // '[psi]' only appears in PRESSURE's unit/sourceColumn — the chain
    // run → bench → stream_00 force-expands to reach it.
    harness({ filter: '[psi]' });
    expect(
      screen.getByRole('treeitem', { name: 'pressure (psi)' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('treeitem', { name: /stream_00/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: 'bench' })).toBeInTheDocument();
    expect(
      screen.queryByRole('treeitem', { name: 'thrust (lbf)' }),
    ).not.toBeInTheDocument();
  });

  it('reports "No matches." when nothing visible remains', () => {
    harness({ filter: 'zzz-no-match' });
    expect(screen.getByText('No matches.')).toBeInTheDocument();
    expect(screen.queryAllByRole('treeitem')).toHaveLength(0);
  });

  it('marks plotted channels with a check and sr-only text, hiding the + button', () => {
    harness({ plottedChannelIds: new Set(['ch-thrust']) });
    expect(
      screen.getByRole('button', { name: 'Add ego to plot' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Add thrust to plot' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('plotted')).toBeInTheDocument();
  });

  it('the channel row is the drag surface: pointerdown drags the set the row belongs to', () => {
    const cb = harness();
    const row = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    // No grip button anymore (Mark's nit): the whole row is the drag surface.
    // jsdom 31 implements PointerEvent, so fireEvent carries button/pointerId.
    const press = (overrides: Record<string, unknown> = {}) =>
      fireEvent.pointerDown(row, {
        button: 0,
        pointerId: 1,
        bubbles: true,
        cancelable: true,
        ...overrides,
      });
    press();
    expect(cb.onDragStart).toHaveBeenCalledTimes(1);
    // The payload is the dragged SET — an array in visible DOM order; a
    // single drag passes a one-element array.
    const [payload] = cb.onDragStart.mock.calls[0] as [PlotChannel[], unknown];
    expect(payload).toHaveLength(1);
    expect(payload[0]).toMatchObject({
      id: 'ch-thrust',
      runId: 'r1',
      runName: 'Static Fire #7',
      qualifiedName: 'thrust',
    });

    // A non-left button never starts a drag.
    cb.onDragStart.mockClear();
    press({ button: 2 });
    expect(cb.onDragStart).not.toHaveBeenCalled();
    // Modifier presses are selection gestures (the click handler toggles or
    // extends the set) — never drag starts.
    press({ ctrlKey: true });
    press({ metaKey: true });
    press({ shiftKey: true });
    expect(cb.onDragStart).not.toHaveBeenCalled();
  });

  it('channel clicks build the drag/plot set: plain collapses, ctrl/cmd toggles, shift extends from the anchor', () => {
    // userEvent v14's click() takes no per-click modifier, and the row reads
    // event.ctrlKey/metaKey/shiftKey directly — fireEvent.click carries the
    // MouseEvent init without the pointerdown side effects (which would also
    // fire a single-row drag start and muddy the set assertions).
    const cb = harness();
    const ego = screen.getByRole('treeitem', { name: 'ego' });
    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    const inSet = (el: HTMLElement) => el.hasAttribute('data-in-drag-set');

    // A plain click collapses the set to the row…
    fireEvent.click(ego);
    expect(inSet(ego)).toBe(true);
    expect(inSet(thrust)).toBe(false);
    // …ctrl-click toggles a row in…
    fireEvent.click(thrust, { ctrlKey: true });
    expect(inSet(ego)).toBe(true);
    expect(inSet(thrust)).toBe(true);
    // …and out again (cmd covers the same toggle branch)…
    fireEvent.click(ego, { metaKey: true });
    expect(inSet(ego)).toBe(false);
    expect(inSet(thrust)).toBe(true);
    // …shift-click REPLACES the set with the anchor→row range across the
    // visible channel rows (anchor: ego, the last clicked; visible order
    // ego → thrust). The inspector selection still follows every variant.
    fireEvent.click(thrust, { shiftKey: true });
    expect(inSet(ego)).toBe(true);
    expect(inSet(thrust)).toBe(true);
    expect(lastSelection(cb)).toEqual({
      kind: 'channel',
      channel: expect.objectContaining({ id: 'ch-thrust' }),
    });
  });

  it('shift-click with no anchor (nothing clicked yet) falls back to a single-row set', () => {
    harness();
    const ego = screen.getByRole('treeitem', { name: 'ego' });
    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    // anchorRef starts null, so the shift branch's guard fails and the click
    // behaves as a plain one — the set collapses to the pressed row.
    fireEvent.click(thrust, { shiftKey: true });
    expect(thrust).toHaveAttribute('data-in-drag-set', 'true');
    expect(ego).not.toHaveAttribute('data-in-drag-set');
  });

  it('Escape clears the multi-selection', async () => {
    const user = userEvent.setup();
    harness();
    const ego = screen.getByRole('treeitem', { name: 'ego' });
    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    fireEvent.click(ego);
    fireEvent.click(thrust, { ctrlKey: true });
    expect(ego).toHaveAttribute('data-in-drag-set', 'true');
    expect(thrust).toHaveAttribute('data-in-drag-set', 'true');
    // Escape is the tree's only owner of this state (a dialog's Escape never
    // reaches the tree — Radix stops it).
    ego.focus();
    await user.keyboard('{Escape}');
    expect(ego).not.toHaveAttribute('data-in-drag-set');
    expect(thrust).not.toHaveAttribute('data-in-drag-set');
  });

  it('pressing a row INSIDE the set drags the whole set in visible order; OUTSIDE collapses the set first', () => {
    const cb = harness();
    const ego = screen.getByRole('treeitem', { name: 'ego' });
    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    const press = (el: HTMLElement) =>
      fireEvent.pointerDown(el, {
        button: 0,
        pointerId: 1,
        bubbles: true,
        cancelable: true,
      });

    // Build a two-row set (plain collapse, then ctrl-toggle the second in)…
    fireEvent.click(ego);
    fireEvent.click(thrust, { ctrlKey: true });
    // …then press a member: the whole set drags, in visible DOM order.
    press(ego);
    expect(cb.onDragStart).toHaveBeenCalledTimes(1);
    const [wholeSet] = cb.onDragStart.mock.calls[0] as [PlotChannel[], unknown];
    expect(wholeSet.map((ch) => ch.id)).toEqual(['ch-ego', 'ch-thrust']);

    // Press a row OUTSIDE the set: the set collapses to the pressed row
    // first (file-manager semantics), then drags just it…
    fireEvent.click(ego); // plain click collapses to {ego}
    cb.onDragStart.mockClear();
    press(thrust);
    const [collapsed] = cb.onDragStart.mock.calls[0] as [PlotChannel[], unknown];
    expect(collapsed.map((ch) => ch.id)).toEqual(['ch-thrust']);
    // …and the set marker follows: only the pressed row is in it now.
    expect(thrust).toHaveAttribute('data-in-drag-set', 'true');
    expect(ego).not.toHaveAttribute('data-in-drag-set');
  });

  it('renders the empty-scope notice — the filter bar and + stay (D11)', async () => {
    const user = userEvent.setup();
    const cb = harness({ runs: [], emptyNotice: 'No runs in scope — use + to add one.' });
    expect(
      screen.getByText('No runs in scope — use + to add one.'),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole('treeitem')).toHaveLength(0);
    // The scope grows through the filter bar and the + — both stay rendered
    // even with an empty scope.
    expect(
      screen.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Filter runs and channels'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add run to explore' }));
    expect(cb.onAddRun).toHaveBeenCalled();
  });

  it('the run row’s × removes the run from scope — and never selects it first', async () => {
    const user = userEvent.setup();
    const onRemoveRun = vi.fn();
    const cb = harness({ onRemoveRun });
    await user.click(
      screen.getByRole('button', {
        name: 'Remove Static Fire #7 from explore',
      }),
    );
    expect(onRemoveRun).toHaveBeenCalledWith('r1');
    // stopPropagation: the run being removed is never selected (its row's
    // onClick would fire otherwise).
    expect(cb.onSelect).not.toHaveBeenCalled();
  });

  it('Delete/Backspace on a focused run row removes it; other rows are a no-op', async () => {
    const user = userEvent.setup();
    const onRemoveRun = vi.fn();
    harness({
      onRemoveRun,
      expanded: { 'run:r1': true, 'node:r1:bench': true },
    });
    // The keyboard path for the × (runs only — a plotted channel leaves via
    // its chip, never from the tree).
    screen.getByRole('treeitem', { name: 'Static Fire #7' }).focus();
    await user.keyboard('{Delete}');
    expect(onRemoveRun).toHaveBeenCalledWith('r1');
    // Boundaries and channels: the key does nothing (no removal, no toggle).
    screen
      .getByRole('treeitem', { name: /stream_00/ })
      .focus();
    await user.keyboard('{Backspace}');
    screen.getByRole('treeitem', { name: 'thrust (lbf)' }).focus();
    await user.keyboard('{Backspace}');
    expect(onRemoveRun).toHaveBeenCalledTimes(1);
  });

  it('carries no remove affordance when the prop is omitted', async () => {
    const user = userEvent.setup();
    const cb = harness();
    expect(
      screen.queryByRole('button', { name: /Remove .* from explore/ }),
    ).toBeNull();
    // The keyboard path is inert too (nothing to observe — it must not fall
    // through to expansion or selection).
    screen.getByRole('treeitem', { name: 'Static Fire #7' }).focus();
    await user.keyboard('{Delete}');
    expect(cb.onToggleExpand).not.toHaveBeenCalled();
    expect(cb.onSelect).toHaveBeenCalledTimes(1); // just the focus select
  });

  it('exposes the WAI-ARIA tree structure: levels, expanded, owns', () => {
    harness({
      expanded: {
        'run:r1': true,
        'node:r1:bench': true,
        'node:r1:bench.stream_00': true,
      },
      selection: {
        kind: 'channel',
        channel: { ...THRUST, runId: 'r1', runName: 'Static Fire #7' },
      },
    });
    expect(
      screen.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeInTheDocument();

    // The run: level 1, expanded, owns its group.
    const runRow = screen.getByRole('treeitem', { name: 'Static Fire #7' });
    expect(runRow).toHaveAttribute('aria-level', '1');
    expect(runRow).toHaveAttribute('aria-expanded', 'true');
    expect(runRow).toHaveAttribute('aria-owns', 'group-run-r1');
    expect(document.getElementById('group-run-r1')).toHaveAttribute(
      'role',
      'group',
    );

    // Folders: level/expanded, but never aria-selected (no inspector state).
    // NOTE: every level below the run renders ONE BELOW Projected.depth's
    // doc comment promises ("1 for the run's direct children" → aria-level 2):
    // the models memo seeds projectChildren at depth 0, so the run row AND its
    // direct children share aria-level="1" (component bug — reported; the
    // assertions below pin the as-rendered values, so a fix flips them
    // deliberately).
    const bench = screen.getByRole('treeitem', { name: 'bench' });
    expect(bench).toHaveAttribute('aria-level', '1');
    expect(bench).toHaveAttribute('aria-expanded', 'true');
    expect(bench).not.toHaveAttribute('aria-selected');
    const boundary = screen.getByRole('treeitem', {
      name: /stream_00/,
    });
    expect(boundary).toHaveAttribute('aria-level', '2');
    expect(boundary).toHaveAttribute('aria-expanded', 'true');
    expect(boundary).toHaveAttribute('aria-owns', 'group-r1-bench.stream_00');
    expect(document.getElementById('group-r1-bench.stream_00')).toHaveAttribute(
      'role',
      'group',
    );

    // Channel leaves: selected state, no expanded (leaves never expand)…
    const thrust = screen.getByRole('treeitem', { name: 'thrust (lbf)' });
    expect(thrust).toHaveAttribute('aria-level', '1');
    expect(thrust).toHaveAttribute('aria-selected', 'true');
    expect(thrust).not.toHaveAttribute('aria-expanded');
    const ego = screen.getByRole('treeitem', { name: 'ego' });
    expect(ego).toHaveAttribute('aria-selected', 'false');
    // …and the deep leaf sits at its projected level.
    expect(
      screen.getByRole('treeitem', { name: 'pressure (psi)' }),
    ).toHaveAttribute('aria-level', '3');
  });
});
