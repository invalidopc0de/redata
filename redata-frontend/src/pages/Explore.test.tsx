import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import Explore from './Explore';
import type { PlotChannel, SeriesResult } from '@/api/timeseries';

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
        <Route path="/explore" element={<Explore />} />
        <Route path="/explore/snapshot/:code" element={<Explore />} />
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
  mocks.runsState = {
    data: { runs: [RUN_A, RUN_B] },
    error: undefined,
    fetching: false,
  };
  mocks.clientQuery.mockImplementation(
    (_doc: { kind?: string }, vars: { runId?: string }) => ({
      toPromise: () =>
        Promise.resolve({
          data: {
            runChannels: vars.runId === RUN_A.id ? [THRUST_ROW, EGO_ROW] : [],
          },
          error: undefined,
        }),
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
