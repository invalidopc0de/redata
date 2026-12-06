import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import Explore from './Explore';
import type { PlotChannel, SeriesResult, Snapshot } from '@/api/timeseries';

// Explore is a page, not a leaf component: the harness mocks its data edges
// the same way TelemetrySection.test.tsx mocks urql — the urql hook, the
// imperative client, and fetchSeries — and drives the real component logic
// (state machine, busy rules, announcements) against them. dygraphs is
// stubbed at the module boundary (jsdom has no canvas); the fake's
// xAxisRange feeds the reload-at-range tests.

const mocks = vi.hoisted(() => ({
  runsState: {
    data: { runs: [] as { id: string; name: string }[] },
    error: undefined as Error | undefined,
    fetching: true,
  },
  clientQuery: vi.fn(),
  clientMutation: vi.fn(),
  fetchSeries: vi.fn(),
  visibleRange: null as [number, number] | null,
  // The plotSnapshot lookup's answer: null = unknown code; snapshotError =
  // a failed lookup (distinct from unknown).
  snapshot: null as unknown,
  snapshotError: undefined as Error | undefined,
}));

vi.mock('urql', () => ({
  useQuery: () => [mocks.runsState, vi.fn()],
}));

// The documents are distinguished by sentinel identity (the operations
// module is never parsed here — fetchSeries is stubbed, so seriesQuery's
// sentinel is inert).
vi.mock('@/api/operations', () => ({
  runsQuery: { kind: 'runs' },
  runChannelsQuery: { kind: 'channels' },
  seriesQuery: { kind: 'series' },
  plotSnapshotQuery: { kind: 'snapshot' },
  createPlotSnapshotDocument: { kind: 'createSnapshot' },
  renamePlotSnapshotDocument: { kind: 'renameSnapshot' },
}));

vi.mock('@/api/client', () => ({
  client: { query: mocks.clientQuery, mutation: mocks.clientMutation },
}));

vi.mock('@/api/timeseries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/timeseries')>();
  return { ...actual, fetchSeries: mocks.fetchSeries };
});

vi.mock('dygraphs', () => ({
  default: class FakeDygraph {
    xAxisRange() {
      return mocks.visibleRange;
    }
    resetZoom() {}
    destroy() {}
    resize() {}
  },
}));

// --- Fixtures ------------------------------------------------------------------

const RUN_A = { id: 'run-a', name: 'Static Fire #7' };
const RUN_B = { id: 'run-b', name: 'Hot Fire #12' };

const THRUST_ROW = {
  id: 'ch-thrust',
  name: 'thrust',
  unit: 'lbf',
  sourceColumn: 'thrust [lbf]',
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
};
const EGO_ROW = {
  id: 'ch-ego',
  name: 'ego',
  unit: null,
  sourceColumn: 'ego',
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
};

const THRUST: PlotChannel = {
  ...THRUST_ROW,
  runId: RUN_A.id,
  runName: RUN_A.name,
};

const seriesFor = (channels: PlotChannel[]): SeriesResult[] =>
  channels.map((c) => ({
    channel: { id: c.id, name: c.name, unit: c.unit },
    timestamps: [Date.parse('2026-12-01T00:00:00Z') / 1000],
    values: [1],
  }));

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location" aria-hidden="true">
      {`${location.pathname}${location.search}`}
    </output>
  );
}

/** Mirrors App.tsx: both routes render Explore (state survives the capture navigation). */
function renderExplore(initialPath = '/explore') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <LocationProbe />
      <Routes>
        {/* StrictMode: the app mounts it, and the seed effect's ref-guard
            idiom must survive the double-effect (a cancelled lookup strands
            the snapshot mode in "loading" forever). */}
        <Route
          path="/explore"
          element={
            <StrictMode>
              <Explore />
            </StrictMode>
          }
        />
        <Route
          path="/explore/snapshot/:code"
          element={
            <StrictMode>
              <Explore />
            </StrictMode>
          }
        />
        <Route path="*" element={<div data-testid="unmatched-route" />} />
      </Routes>
    </MemoryRouter>,
  );
}

const locationText = () => screen.getByTestId('location').textContent;
const snapshotButton = () => screen.getByRole('button', { name: 'Snapshot' });
const statusRegion = () => screen.getByRole('status');

async function expandRunA(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole('button', { name: `Expand ${RUN_A.name}` }),
  );
  await screen.findByRole('button', { name: 'Add thrust to plot' });
}

async function addThrust(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Add thrust to plot' }));
  await screen.findByRole('button', {
    name: 'Remove thrust (lbf) from plot',
  });
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.visibleRange = null;
  mocks.snapshot = null;
  mocks.snapshotError = undefined;
  mocks.runsState = {
    data: { runs: [RUN_A, RUN_B] },
    error: undefined,
    fetching: false,
  };
  mocks.clientQuery.mockImplementation(
    (doc: { kind?: string }, vars: { runId?: string }) => ({
      toPromise: () => {
        if (doc?.kind === 'snapshot') {
          return Promise.resolve({
            data: { plotSnapshot: mocks.snapshot },
            error: mocks.snapshotError,
          });
        }
        return Promise.resolve({
          data: {
            runChannels: vars.runId === RUN_A.id ? [THRUST_ROW, EGO_ROW] : [],
          },
          error: undefined,
        });
      },
    }),
  );
  mocks.fetchSeries.mockImplementation(async (channels: PlotChannel[]) =>
    seriesFor(channels),
  );
  mocks.clientMutation.mockImplementation(() => ({
    toPromise: () => Promise.resolve({ data: {}, error: undefined }),
  }));
});

describe('Explore snapshot capture (one click, D7)', () => {
  it('is disabled until a channel is plotted and the series query settles', async () => {
    const user = userEvent.setup();
    renderExplore();
    expect(snapshotButton()).toBeDisabled(); // nothing plotted

    await expandRunA(user);
    expect(snapshotButton()).toBeDisabled(); // channels loaded, nothing plotted

    // In flight: the one-plot-operation-at-a-time rule extends to capture.
    let resolveSeries: ((v: SeriesResult[]) => void) | undefined;
    mocks.fetchSeries.mockImplementation(
      () =>
        new Promise<SeriesResult[]>((resolve) => {
          resolveSeries = resolve;
        }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Add thrust to plot' }),
    );
    await waitFor(() => expect(snapshotButton()).toBeDisabled());
    resolveSeries?.(seriesFor([THRUST]));

    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    expect(snapshotButton()).toBeEnabled(); // settled + non-empty
  });

  it('captures, copies the link, and navigates to the snapshot route', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    let resolveMutation: ((v: unknown) => void) | undefined;
    let mutationVars: unknown;
    mocks.clientMutation.mockImplementation(
      (_doc: { kind?: string }, vars: unknown) => {
        mutationVars = vars;
        return {
          toPromise: () =>
            new Promise((resolve) => {
              resolveMutation = resolve;
            }),
        };
      },
    );

    await user.click(snapshotButton());
    expect(snapshotButton()).toBeDisabled(); // busy during the mutation

    resolveMutation?.({
      data: { createPlotSnapshot: { code: 'abc234def' } },
      error: undefined,
    });

    // The mutation carries the plotted ids + the committed range/buckets.
    await waitFor(() => expect(mutationVars).toBeDefined());
    expect(mutationVars).toMatchObject({
      input: {
        channelIds: ['ch-thrust'],
        buckets: 1200,
      },
    });
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/explore/snapshot/abc234def`,
      ),
    );
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/abc234def'),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent(
        'Snapshot created — link copied',
      ),
    );
  });

  it('falls back to the strip wording when the clipboard refuses', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: { createPlotSnapshot: { code: 'zz99' } },
          error: undefined,
        }),
    }));

    await user.click(snapshotButton());
    await waitFor(() => expect(locationText()).toBe('/explore/snapshot/zz99'));
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent(
        'Snapshot created — copy the link from the snapshot strip',
      ),
    );
  });

  it('surfaces a server failure as a callout; the same click retries', async () => {
    const user = userEvent.setup();
    stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: undefined,
          error: new Error('channel not found: ch-thrust'),
        }),
    }));
    await user.click(snapshotButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'channel not found: ch-thrust',
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('channel not found'),
    );
    expect(locationText()).toBe('/explore'); // nothing stored, no navigation
    expect(snapshotButton()).toBeEnabled(); // retry is the same click

    // Retry once the failure is lifted: capture succeeds and navigates.
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: { createPlotSnapshot: { code: 'retry123' } },
          error: undefined,
        }),
    }));
    await user.click(snapshotButton());
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/retry123'),
    );
  });
});

// --- Snapshot mode (seeding, D4) ------------------------------------------------

const FROZEN: Snapshot = {
  code: 'frozen01',
  name: 'deck baseline',
  createdAt: '2026-12-05T08:00:00.000Z',
  from: '2026-12-01T00:00:00Z',
  to: '2026-12-01T00:09:59Z',
  buckets: 300,
  channels: [
    {
      id: 'ch-thrust',
      name: 'thrust',
      unit: 'lbf',
      sourceColumn: 'thrust [lbf]',
      rowCount: 600,
      tsMin: '2026-12-01T00:00:00Z',
      tsMax: '2026-12-01T00:09:59Z',
      runId: RUN_A.id,
      runName: RUN_A.name,
    },
    {
      id: 'ch-ego',
      name: 'ego',
      unit: null,
      sourceColumn: 'ego',
      rowCount: 600,
      tsMin: '2026-12-01T00:00:00Z',
      tsMax: '2026-12-01T00:09:59Z',
      runId: RUN_A.id,
      runName: RUN_A.name,
    },
  ],
};

describe('Explore snapshot mode', () => {
  it('seeds the plot from the frozen definition and re-queries with the captured buckets', async () => {
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01');

    // The lookup ran once for the code…
    await waitFor(() =>
      expect(mocks.clientQuery).toHaveBeenCalledWith(
        { kind: 'snapshot' },
        { code: 'frozen01' },
      ),
    );
    // …and the series re-query carries exactly the frozen parameters.
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalled());
    expect(mocks.fetchSeries).toHaveBeenCalledWith(
      [
        { ...THRUST_ROW, runId: RUN_A.id, runName: RUN_A.name },
        { ...EGO_ROW, runId: RUN_A.id, runName: RUN_A.name },
      ],
      { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:09:59Z' },
      300,
    );

    // Chips label from the frozen rows; the caption reports the frozen buckets.
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    expect(
      screen.getByRole('button', { name: 'Remove ego from plot' }),
    ).toBeVisible();
    const caption = screen
      .getByRole('region', { name: 'Plot' })
      .querySelector('figcaption');
    expect(caption?.textContent).toContain('300 buckets');
    expect(caption?.textContent).toContain('00:00:00 → 00:09:59 UTC');

    // The provenance strip names the baseline.
    const strip = screen.getByRole('group', { name: 'Snapshot' });
    expect(strip).toHaveTextContent('deck baseline');
    expect(strip).toHaveTextContent('captured 2026-12-05 08:00:00 UTC');
    expect(strip).toHaveTextContent('2 channels');
  });

  it('unknown code: not-found callout, session continues as a normal Explore', async () => {
    mocks.snapshot = null; // the server's null for an unknown code
    renderExplore('/explore/snapshot/nope9999');

    expect(
      await screen.findByText('Snapshot not found — exploring live data'),
    ).toBeInTheDocument();
    // Not a dead end: the tree is live and nothing was queried for a plot.
    expect(
      screen.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeInTheDocument();
    expect(mocks.fetchSeries).not.toHaveBeenCalled();
  });

  it('series failure on seed: loud callout, strip stays, plot rolls back to empty', async () => {
    mocks.snapshot = FROZEN;
    mocks.fetchSeries.mockRejectedValue(
      new Error('channel not found: ch-thrust'),
    );
    renderExplore('/explore/snapshot/frozen01');

    // The server's message reaches the plot-pane callout (D2's loud failure).
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'channel not found: ch-thrust',
    );
    // The strip stays (the citation exists even though the data doesn't).
    expect(screen.getByRole('group', { name: 'Snapshot' })).toBeInTheDocument();
    // The seeded channels roll back — no stranded, unremovable chips.
    expect(
      screen.getByText('Drag a channel here, or select one and press +'),
    ).toBeInTheDocument();
  });

  it('capture from a seeded session branches to a NEW code (baseline untouched)', async () => {
    const user = userEvent.setup();
    stubClipboard();
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    // A fresh capture mints a new code; the address bar becomes the new link.
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: { createPlotSnapshot: { code: 'branch01' } },
          error: undefined,
        }),
    }));
    await user.click(snapshotButton());
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/branch01'),
    );
    // The mutation carried the seeded (frozen) triple.
    expect(mocks.clientMutation).toHaveBeenCalledWith(
      { kind: 'createSnapshot' },
      {
        input: {
          channelIds: ['ch-thrust', 'ch-ego'],
          from: '2026-12-01T00:00:00Z',
          to: '2026-12-01T00:09:59Z',
          buckets: 300,
        },
      },
    );
  });

  it('rename journey: pencil → input → Enter saves via renamePlotSnapshot', async () => {
    const user = userEvent.setup();
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    mocks.clientMutation.mockImplementation(
      (_doc: { kind?: string }, vars: { code: string; name: string }) => ({
        toPromise: () =>
          Promise.resolve({
            data: {
              renamePlotSnapshot: { code: vars.code, name: vars.name },
            },
            error: undefined,
          }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, 'review deck v2');
    await user.keyboard('{Enter}');

    await waitFor(() =>
      expect(mocks.clientMutation).toHaveBeenCalledWith(
        { kind: 'renameSnapshot' },
        { code: 'frozen01', name: 'review deck v2' },
      ),
    );
    // The strip updates and the change is announced politely.
    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'Snapshot' })).toHaveTextContent(
        'review deck v2',
      ),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent(
        'Snapshot renamed to review deck v2',
      ),
    );
  });
});

// --- ?run= entry hint (D6) + reloadAtRange rollback ------------------------------

describe('Explore ?run= entry hint', () => {
  it('auto-expands the matching run through the lazy path and plots nothing', async () => {
    renderExplore('/explore?run=run-a');
    // The hinted run's channels lazy-load via the existing expand path…
    await screen.findByRole('button', { name: 'Add thrust to plot' });
    expect(mocks.clientQuery).toHaveBeenCalledWith(
      { kind: 'channels' },
      { runId: 'run-a' },
    );
    // …exactly once (expand-once: the ref guard survives StrictMode's
    // double-mount and a re-expand never re-fetches).
    const channelCalls = mocks.clientQuery.mock.calls.filter(
      ([doc]) => (doc as { kind?: string })?.kind === 'channels',
    );
    expect(channelCalls).toHaveLength(1);
    // …and nothing is auto-plotted (plotting stays the deliberate action).
    expect(mocks.fetchSeries).not.toHaveBeenCalled();
    expect(screen.queryByText('plotted:')).toBeNull();
  });

  it('ignores an unknown run id silently — no fetch, no error state', async () => {
    renderExplore('/explore?run=nope');
    // The runs list settles and the tree renders normally…
    await screen.findByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    // …the hint matched nothing: no channel fetch, nothing plotted, no alert.
    expect(
      mocks.clientQuery.mock.calls.filter(
        ([doc]) => (doc as { kind?: string })?.kind === 'channels',
      ),
    ).toHaveLength(0);
    expect(mocks.fetchSeries).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores ?run= on a snapshot route (the code already carries run context)', async () => {
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01?run=run-a');
    // The seed path runs (frozen channels render)…
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    // …but the hint never triggers a separate lazy-fetch for run-a.
    expect(
      mocks.clientQuery.mock.calls.filter(
        ([doc]) => (doc as { kind?: string })?.kind === 'channels',
      ),
    ).toHaveLength(0);
  });
});

describe('Explore reloadAtRange rollback', () => {
  it('keeps the committed range when a zoom re-query fails (no stale-caption drift)', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    const caption = () =>
      screen.getByRole('region', { name: 'Plot' }).querySelector('figcaption')
        ?.textContent;
    // The committed range is the channel's full span.
    expect(caption()).toContain('00:00:00 → 00:09:59 UTC');

    // Zoom to a sub-range, then fail the re-query.
    mocks.visibleRange = [
      Date.parse('2026-12-01T00:02:00Z'),
      Date.parse('2026-12-01T00:04:00Z'),
    ];
    mocks.fetchSeries.mockRejectedValue(new Error('boom'));
    await user.click(
      screen.getByRole('button', { name: 'Reload at this range' }),
    );

    // The failure surfaces…
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
    // …but the range commit rolled back: the caption still shows the full
    // range, never the zoomed one the failed query would have committed.
    expect(caption()).toContain('00:00:00 → 00:09:59 UTC');
    expect(caption()).not.toContain('00:02:00');
  });
});
