import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router';
import Explore from './Explore';
import type { PlotChannel, SeriesResult, Snapshot } from '@/api/timeseries';

// Explore is a page, not a leaf component: the harness mocks its data edges
// the same way TelemetrySection.test.tsx mocks urql — the urql hook, the
// imperative client, and fetchSeries — and drives the real component logic
// (state machine, busy rules, announcements) against them. dygraphs is
// stubbed at the module boundary (jsdom has no canvas); the fake models the
// real xAxisRange() contract (never null — the data extent when unzoomed,
// the dateWindow when zoomed), which feeds the reload-at-range and capture
// tests, and records the dateWindow/resetZoom calls so the seed-viewport
// tests can assert the frozen zoom window rode the seeded graph's creation.

const mocks = vi.hoisted(() => ({
  runsState: {
    data: { runs: [] as { id: string; name: string }[] },
    error: undefined as Error | undefined,
    fetching: true,
  },
  clientQuery: vi.fn(),
  clientMutation: vi.fn(),
  fetchSeries: vi.fn(),
  // The user's zoom window (dygraphs' dateWindow); null = not zoomed.
  zoomRange: null as [number, number] | null,
  // The fake's data extent (the fixture's full span) — what xAxisRange()
  // reports when unzoomed.
  dataRange: [
    Date.parse('2026-12-01T00:00:00Z'),
    Date.parse('2026-12-01T00:09:59Z'),
  ] as [number, number],
  // The plotSnapshot lookup's answer: null = unknown code; snapshotError =
  // a failed lookup (distinct from unknown).
  snapshot: null as unknown,
  snapshotError: undefined as Error | undefined,
  // Per-code lookup answers (the Back/Forward-between-codes tests): when
  // set, it overrides `snapshot` for the matching code.
  snapshotByCode: undefined as
    Record<string, { snapshot?: unknown; error?: Error }> | undefined,
  // The dygraphs instances created during the test (the seed-zoom tests
  // assert the frozen window rode the seeded graph's creation, and the
  // reset-zoom parity test that the reset path reaches the seeded graph).
  graphs: [] as { dateWindow: [number, number] | null; resetZooms: number }[],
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
    // The dateWindow the graph was created with (dygraphs' option) — the
    // seed-zoom tests assert the frozen window rode the seeded graph's
    // creation (the graph is recreated on series change, which clears
    // dateWindow_, so the window must be there at creation).
    dateWindow: [number, number] | null = null;
    // The resetZoom call count (the reset-parity test).
    resetZooms = 0;
    constructor(
      _container: unknown,
      _data: unknown,
      options: { dateWindow?: [number, number] },
    ) {
      this.dateWindow = options?.dateWindow ?? null;
      mocks.graphs.push(this);
    }
    xAxisRange() {
      return mocks.zoomRange ?? mocks.dataRange;
    }
    isZoomed() {
      return mocks.zoomRange !== null;
    }
    resetZoom() {
      this.resetZooms += 1;
    }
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

/**
 * Test-only history controls: the CR-2-1 state machine needs REAL Back/
 * Forward navigation between codes (a re-render with a new param would not
 * exercise the history, the refs, or the generation guard).
 */
function TestNav() {
  const navigate = useNavigate();
  return (
    <div data-testid="test-nav">
      <button onClick={() => navigate('/explore')}>bare</button>
      <button onClick={() => navigate('/explore/snapshot/alpha01')}>
        alpha
      </button>
      <button onClick={() => navigate('/explore/snapshot/beta01')}>beta</button>
      <button onClick={() => navigate(-1)}>back</button>
      <button onClick={() => navigate(1)}>forward</button>
    </div>
  );
}

/** Mirrors App.tsx: both routes render Explore (state survives the capture navigation). */
function renderExplore(initialPath = '/explore') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <LocationProbe />
      <TestNav />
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
  mocks.zoomRange = null;
  mocks.snapshot = null;
  mocks.snapshotError = undefined;
  mocks.snapshotByCode = undefined;
  mocks.graphs.length = 0;
  mocks.runsState = {
    data: { runs: [RUN_A, RUN_B] },
    error: undefined,
    fetching: false,
  };
  mocks.clientQuery.mockImplementation(
    (doc: { kind?: string }, vars: { runId?: string; code?: string }) => ({
      toPromise: () => {
        if (doc?.kind === 'snapshot') {
          const keyed = mocks.snapshotByCode?.[vars.code ?? ''];
          if (keyed) {
            return Promise.resolve({
              data: { plotSnapshot: keyed.snapshot ?? null },
              error: keyed.error,
            });
          }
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

  it('captures, copies the link, and stays put — no navigation, no re-query (non-mutating)', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    const seriesCallsBeforeCapture = mocks.fetchSeries.mock.calls.length;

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

    // The mutation carries the plotted ids + the QUERIED range/buckets the
    // session holds. Unzoomed: the zoom fields are absent (both-or-neither,
    // D7's zoom refinement — from/to are never the zoom window).
    await waitFor(() => expect(mutationVars).toBeDefined());
    expect(mutationVars).toStrictEqual({
      input: {
        channelIds: ['ch-thrust'],
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-01T00:09:59.000Z',
        buckets: 1200,
      },
    });
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/explore/snapshot/abc234def`,
      ),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent(
        'Snapshot created — link copied',
      ),
    );
    // NON-MUTATING (Mark, 2026-12-06): the user stays exactly where they
    // are — the address bar keeps showing the live page, no seed lookup
    // fires for the captured code, and no series re-query runs.
    expect(locationText()).toBe('/explore');
    expect(
      mocks.clientQuery.mock.calls.filter(
        ([doc]) => (doc as { kind?: string })?.kind === 'snapshot',
      ),
    ).toHaveLength(0);
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(seriesCallsBeforeCapture);
    expect(snapshotButton()).toBeEnabled(); // the busy window released
  });

  it('repeatable: each click mints a NEW code and copies its link; the view never moves', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    const seriesCallsBeforeCapture = mocks.fetchSeries.mock.calls.length;

    // Two codes in sequence — the mutation answers, the handler copies.
    const codes = ['code0001', 'code0002'];
    let call = 0;
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: { createPlotSnapshot: { code: codes[call++ % codes.length] } },
          error: undefined,
        }),
    }));

    await user.click(snapshotButton());
    await waitFor(() => expect(snapshotButton()).toBeEnabled());
    await user.click(snapshotButton());
    await waitFor(() => expect(snapshotButton()).toBeEnabled());

    // Two distinct links, two distinct codes — each capture its own
    // snapshot (repeatable capture, D7).
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenNthCalledWith(
      1,
      `${window.location.origin}/explore/snapshot/code0001`,
    );
    expect(writeText).toHaveBeenNthCalledWith(
      2,
      `${window.location.origin}/explore/snapshot/code0002`,
    );
    // …and the user stayed on the live page for both: no navigation, no
    // re-query attributable to the captures.
    expect(locationText()).toBe('/explore');
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(seriesCallsBeforeCapture);
  });

  it('zoomed capture carries the QUERIED range + the visible window as zoomFrom/zoomTo', async () => {
    const user = userEvent.setup();
    stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // The user has zoomed into a sub-range of the committed one (the
    // dateWindow the drag set — dygraphs' isZoomed('x') is true).
    mocks.zoomRange = [
      Date.parse('2026-12-01T00:02:00Z'),
      Date.parse('2026-12-01T00:04:00Z'),
    ];
    let mutationVars: unknown;
    mocks.clientMutation.mockImplementation(
      (_doc: { kind?: string }, vars: unknown) => {
        mutationVars = vars;
        return {
          toPromise: () =>
            Promise.resolve({
              data: { createPlotSnapshot: { code: 'zoom42' } },
              error: undefined,
            }),
        };
      },
    );

    await user.click(snapshotButton());
    // from/to stay the QUERIED range the session holds — "the query range
    // should be the same after a snapshot for the current user and even
    // for the snapshot" (Mark, 2026-12-06) — while the visible window
    // rides alongside as zoomFrom/zoomTo (the same ms→RFC3339 conversion
    // reloadAtRange uses), so the recipient's graph opens zoomed into the
    // same times. The round-3 behavior (from/to = the visible window)
    // conflated the two ranges and is superseded.
    await waitFor(() => expect(mutationVars).toBeDefined());
    expect(mutationVars).toStrictEqual({
      input: {
        channelIds: ['ch-thrust'],
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-01T00:09:59.000Z',
        buckets: 1200,
        zoomFrom: '2026-12-01T00:02:00.000Z',
        zoomTo: '2026-12-01T00:04:00.000Z',
      },
    });
    // Non-mutating here too: the user stays on the live page.
    expect(locationText()).toBe('/explore');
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
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent(
        'Snapshot created — copy the link from the snapshot strip',
      ),
    );
    // Still non-mutating: the user stays on the live page.
    expect(locationText()).toBe('/explore');
  });

  it('surfaces a server failure as a callout; the same click retries', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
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

    // Retry once the failure is lifted: capture succeeds — the link is
    // copied, and the user still stays put.
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: { createPlotSnapshot: { code: 'retry123' } },
          error: undefined,
        }),
    }));
    await user.click(snapshotButton());
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/explore/snapshot/retry123`,
      ),
    );
    expect(locationText()).toBe('/explore');
  });

  it('a navigation DURING the capture completes non-mutatingly — the capture never pushes (CR-3-3 class, retired guard)', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // The mid-capture navigation lands on a clean seed (alpha01) — no
    // not-found announcement to race the capture's in the status region.
    mocks.snapshotByCode = { alpha01: { snapshot: SNAP_ALPHA } };

    let resolveMutation: ((v: unknown) => void) | undefined;
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        new Promise((resolve) => {
          resolveMutation = resolve;
        }),
    }));

    await user.click(snapshotButton());
    expect(snapshotButton()).toBeDisabled(); // busy during the mutation

    // The user moves (Back, Forward, a link — any navigation) DURING the
    // capture mutation.
    await user.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await screen.findByRole('button', { name: 'Remove ego from plot' });

    // The mutation resolves: the snapshot exists — the clipboard copy and
    // the polite announcement stay (the artifact is useful: the link can
    // be pasted) — and the capture pushes NOTHING: the user's navigation
    // stands (the old post-mutation push and its location-key guard are
    // retired with the non-mutating capture redesign).
    resolveMutation?.({
      data: { createPlotSnapshot: { code: 'xyz789' } },
      error: undefined,
    });
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/explore/snapshot/xyz789`,
      ),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent(
        'Snapshot created — link copied',
      ),
    );
    expect(locationText()).toBe('/explore/snapshot/alpha01');
    expect(snapshotButton()).toBeEnabled(); // the busy window released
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
  zoomFrom: null,
  zoomTo: null,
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
    // …exactly once — a call count, not just "at least": StrictMode's
    // double-effect must not double-fetch (the ref guard's contract, CR-2-7).
    expect(
      mocks.clientQuery.mock.calls.filter(
        ([doc]) => (doc as { kind?: string })?.kind === 'snapshot',
      ),
    ).toHaveLength(1);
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

    // Unzoomed capture: no initial viewport is applied — every graph
    // created opens on the plain queried range (the zoom fields are
    // absent, so the frozen-window path never engages).
    expect(mocks.graphs.length).toBeGreaterThan(0);
    expect(mocks.graphs.every((g) => g.dateWindow === null)).toBe(true);
  });

  it('seeds zoomed: the frozen zoom window becomes the initial viewport (D7 zoom refinement)', async () => {
    mocks.snapshot = {
      ...FROZEN,
      code: 'zoomed01',
      zoomFrom: '2026-12-01T00:02:00Z',
      zoomTo: '2026-12-01T00:04:00Z',
    };
    renderExplore('/explore/snapshot/zoomed01');

    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    // The seed re-queries with the captured QUERIED parameters — the
    // viewport is a lens on top of the query, never a replacement for it.
    expect(mocks.fetchSeries).toHaveBeenCalledWith(
      [
        { ...THRUST_ROW, runId: RUN_A.id, runName: RUN_A.name },
        { ...EGO_ROW, runId: RUN_A.id, runName: RUN_A.name },
      ],
      { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:09:59Z' },
      300,
    );

    // …and the seeded graph was created zoomed to the frozen window:
    // dygraphs clears dateWindow_ whenever the graph is recreated, so the
    // window has to ride the (re)creation — the TimeseriesPlot prop,
    // committed in the same batch as the series.
    const graph = mocks.graphs[mocks.graphs.length - 1];
    expect(graph.dateWindow).toEqual([
      Date.parse('2026-12-01T00:02:00Z'),
      Date.parse('2026-12-01T00:04:00Z'),
    ]);
  });

  it('replays an echoed sub-second range unchanged — the full-precision round trip', async () => {
    // The server renders the snapshot's replay boundaries with
    // millisecond precision (the sub-second fix), so the captured
    // boundary survives the round trip: the seeded re-query carries the
    // echoed strings EXACTLY (no re-formatting, no truncation), and the
    // frozen window parses to exact integer milliseconds for the
    // dateWindow — the recipient replays the capturing user's boundary
    // to the millisecond.
    mocks.snapshot = {
      ...FROZEN,
      code: 'mszoom01',
      from: '2026-12-01T00:00:00.123Z',
      to: '2026-12-01T00:09:59.456Z',
      zoomFrom: '2026-12-01T00:02:00.789Z',
      zoomTo: '2026-12-01T00:04:00.321Z',
    };
    renderExplore('/explore/snapshot/mszoom01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });

    expect(mocks.fetchSeries).toHaveBeenCalledWith(
      [
        { ...THRUST_ROW, runId: RUN_A.id, runName: RUN_A.name },
        { ...EGO_ROW, runId: RUN_A.id, runName: RUN_A.name },
      ],
      { from: '2026-12-01T00:00:00.123Z', to: '2026-12-01T00:09:59.456Z' },
      300,
    );
    const graph = mocks.graphs[mocks.graphs.length - 1];
    expect(graph.dateWindow).toEqual([
      Date.parse('2026-12-01T00:02:00.789Z'),
      Date.parse('2026-12-01T00:04:00.321Z'),
    ]);
  });

  it('reset zoom reaches the seeded graph — the session then behaves like a normal Explore (D7 parity)', async () => {
    const user = userEvent.setup();
    mocks.snapshot = {
      ...FROZEN,
      code: 'zoomed01',
      zoomFrom: '2026-12-01T00:02:00Z',
      zoomTo: '2026-12-01T00:04:00Z',
    };
    renderExplore('/explore/snapshot/zoomed01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    const seriesCalls = mocks.fetchSeries.mock.calls.length;

    // The seeded session opens zoomed (the window rode the graph's
    // creation)…
    const graph = mocks.graphs[mocks.graphs.length - 1];
    expect(graph.dateWindow).toEqual([
      Date.parse('2026-12-01T00:02:00Z'),
      Date.parse('2026-12-01T00:04:00Z'),
    ]);
    expect(graph.resetZooms).toBe(0);

    // …and Reset zoom is the ordinary dygraphs reset on THAT graph: it
    // returns to the data extent, which for the bucketed axis is the
    // queried range — the plot's own range — the same behavior the
    // capturing user has. The fake models the call and the wiring; the
    // extent parity itself is dygraphs' native contract, verified
    // end-to-end in the e2e zoom spec.
    await user.click(screen.getByRole('button', { name: 'Reset zoom' }));
    expect(graph.resetZooms).toBe(1);
    // Nothing else moved: no re-query, still the same code.
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(seriesCalls);
    expect(locationText()).toBe('/explore/snapshot/zoomed01');
  });

  it('unknown code: not-found callout, session continues as a normal Explore', async () => {
    mocks.snapshot = null; // the server's null for an unknown code
    renderExplore('/explore/snapshot/nope9999');

    // Scoped to the callout: the announcement (CR-2-8) puts the same text
    // in the polite live region, so a bare text query would match twice.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Snapshot not found — exploring live data',
    );
    // Not a dead end: the tree is live and nothing was queried for a plot.
    expect(
      screen.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeInTheDocument();
    expect(mocks.fetchSeries).not.toHaveBeenCalled();
    // The loud state announces politely too (CR-2-8 — the rename/capture
    // paths' announce-both pattern; the Alert is assertive).
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent(
        'Snapshot not found — exploring live data',
      ),
    );
  });

  it('lookup failure: callout with the server message + polite announcement', async () => {
    // A failed lookup (distinct from unknown): the message reaches both the
    // callout and the live region (CR-2-8).
    mocks.snapshotError = new Error('lookup exploded');
    renderExplore('/explore/snapshot/frozen01');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'lookup exploded',
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('lookup exploded'),
    );
    // The session continues as a normal Explore: no plot queried.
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
    const writeText = stubClipboard();
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    // A fresh capture mints a new code; the link arrives via the clipboard
    // — the user stays on the baseline page (capture is non-mutating).
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: { createPlotSnapshot: { code: 'branch01' } },
          error: undefined,
        }),
    }));
    await user.click(snapshotButton());
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/explore/snapshot/branch01`,
      ),
    );
    // The mutation carried the seeded (frozen) triple — unzoomed, so no
    // zoom fields (the seeded session never zoomed on its own).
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
    // The baseline session is untouched: the user stays on it, strip and
    // chips intact (the branch exists as a new snapshot, never an edit).
    expect(locationText()).toBe('/explore/snapshot/frozen01');
    expect(strip()).toHaveTextContent('deck baseline');
    expect(
      screen.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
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

  it('rename: an empty draft clears the name via null (CR-2-4)', async () => {
    const user = userEvent.setup();
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    mocks.clientMutation.mockImplementation(
      (
        _doc: { kind?: string },
        vars: { code: string; name: string | null },
      ) => ({
        toPromise: () =>
          Promise.resolve({
            data: { renamePlotSnapshot: { code: vars.code, name: vars.name } },
            error: undefined,
          }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    await user.clear(input);
    await user.keyboard('{Enter}');

    // The mutation carries null — the resolver's clear semantics — and the
    // strip + announcement fall back to "unnamed".
    await waitFor(() =>
      expect(mocks.clientMutation).toHaveBeenCalledWith(
        { kind: 'renameSnapshot' },
        { code: 'frozen01', name: null },
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'Snapshot' })).toHaveTextContent(
        'unnamed',
      ),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Snapshot renamed to unnamed'),
    );
  });

  it('rename survives Back/Forward — the re-applied record carries the new name, no refetch', async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = {
      alpha01: { snapshot: SNAP_ALPHA },
      beta01: { snapshot: SNAP_BETA },
    };
    renderExplore('/explore/snapshot/alpha01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    mocks.clientMutation.mockImplementation(
      (_doc: { kind?: string }, vars: { code: string; name: string }) => ({
        toPromise: () =>
          Promise.resolve({
            data: { renamePlotSnapshot: { code: vars.code, name: vars.name } },
            error: undefined,
          }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    await user.clear(input);
    await user.type(input, 'renamed deck');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(strip()).toHaveTextContent('renamed deck'));

    // Away and Back: the re-applied record carries the new name — the
    // rename updated the stored outcome (the per-code record is the
    // single source for re-apply), and the re-apply path reads it back.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() => expect(strip()).toHaveTextContent('beta deck'));
    await user.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await screen.findByRole('button', { name: 'Remove ego from plot' });
    await waitFor(() => expect(strip()).toHaveTextContent('renamed deck'));

    // No refetch loop: one lookup per code, one rename mutation — the
    // re-apply never re-queries, and nothing re-triggers the rename.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(snapshotCallsFor('alpha01')).toHaveLength(1);
    const renameCalls = mocks.clientMutation.mock.calls.filter(
      ([doc]) => (doc as { kind?: string })?.kind === 'renameSnapshot',
    );
    expect(renameCalls).toHaveLength(1);
  });
});

// --- Back/Forward between codes + the seed window (CR-2-1, CR-2-2) --------------

const SNAP_ALPHA: Snapshot = {
  ...FROZEN,
  code: 'alpha01',
  name: 'alpha deck',
};
const SNAP_BETA: Snapshot = {
  ...FROZEN,
  code: 'beta01',
  name: 'beta deck',
  channels: [{ ...EGO_ROW, runId: RUN_A.id, runName: RUN_A.name }],
};

const strip = () => screen.getByRole('group', { name: 'Snapshot' });
const snapshotCallsFor = (code: string) =>
  mocks.clientQuery.mock.calls.filter(
    ([doc, vars]) =>
      (doc as { kind?: string })?.kind === 'snapshot' &&
      (vars as { code?: string })?.code === code,
  );

describe('Explore snapshot Back/Forward (CR-2-1)', () => {
  it('re-applies stored outcomes per code — no refetch, no permanent loading, no cross-code state', async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = {
      alpha01: { snapshot: SNAP_ALPHA },
      beta01: { snapshot: SNAP_BETA },
    };
    renderExplore('/explore/snapshot/alpha01');

    // A seeds: its strip and its chips (thrust + ego).
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    expect(strip()).toHaveTextContent('alpha deck');

    // → B (push): B seeds with its own single-channel definition.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(strip()).toHaveTextContent('beta deck'));
    // B's series landed: A's thrust chip is gone, B's ego chip remains.
    await waitFor(() =>
      expect(
        screen.queryByRole('button', {
          name: 'Remove thrust (lbf) from plot',
        }),
      ).toBeNull(),
    );
    expect(
      screen.getByRole('button', { name: 'Remove ego from plot' }),
    ).toBeInTheDocument();

    // Back: A's stored record re-applies — the strip names A and A's chips
    // return (no permanent "loading", no B's channels under A's URL), and
    // NO second lookup happens: the fetch guard keys "currently handling
    // code X", never "ever fetched X".
    await user.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    await waitFor(() => expect(strip()).toHaveTextContent('alpha deck'));
    expect(
      screen.getByRole('button', { name: 'Remove ego from plot' }),
    ).toBeInTheDocument();

    // Forward again: B's record re-applies the same way.
    await user.click(screen.getByRole('button', { name: 'forward' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(strip()).toHaveTextContent('beta deck'));

    // One lookup per code, ever — Back/Forward re-apply the record.
    expect(snapshotCallsFor('alpha01')).toHaveLength(1);
    expect(snapshotCallsFor('beta01')).toHaveLength(1);
  });

  it('drops a late seed commit when the code changed mid-flight (the capture → Back race)', async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = { alpha01: { snapshot: SNAP_ALPHA } };
    // beta01's lookup stays pending until the test releases it.
    const impl = mocks.clientQuery.getMockImplementation()!;
    const pending: ((value: unknown) => void)[] = [];
    mocks.clientQuery.mockImplementation(
      (doc: { kind?: string }, vars: { runId?: string; code?: string }) => {
        if (doc?.kind === 'snapshot' && vars.code === 'beta01') {
          return {
            toPromise: () =>
              new Promise((resolve) => {
                pending.push(resolve);
              }),
          };
        }
        return impl(doc, vars);
      },
    );
    renderExplore('/explore/snapshot/alpha01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });

    // → B: its lookup starts and stays pending…
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(pending).toHaveLength(1));

    // …Back to A BEFORE B resolves: A's record re-applies.
    await user.click(screen.getByRole('button', { name: 'back' }));
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });
    await waitFor(() => expect(strip()).toHaveTextContent('alpha deck'));

    // B's late commit lands now — the generation guard drops it: A's route
    // and state are untouched.
    pending[0]?.({ data: { plotSnapshot: SNAP_BETA }, error: undefined });
    expect(locationText()).toBe('/explore/snapshot/alpha01');
    expect(strip()).toHaveTextContent('alpha deck');
    expect(screen.queryByText('beta deck')).toBeNull();
    // No single-channel ego query: B's series was never committed.
    expect(
      mocks.fetchSeries.mock.calls.filter(
        ([channels]) => channels.length === 1 && channels[0].id === 'ch-ego',
      ),
    ).toHaveLength(0);

    // The dropped attempt left no record: revisiting B re-seeds (a SECOND
    // lookup) — proving the stale commit never stored B's outcome.
    await user.click(screen.getByRole('button', { name: 'forward' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[1]?.({ data: { plotSnapshot: SNAP_BETA }, error: undefined });
    await waitFor(() => expect(strip()).toHaveTextContent('beta deck'));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', {
          name: 'Remove thrust (lbf) from plot',
        }),
      ).toBeNull(),
    );
    expect(snapshotCallsFor('beta01')).toHaveLength(2);
  });

  it("a late seed commit doesn't hijack a bare /explore session", async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = { alpha01: { snapshot: SNAP_ALPHA } };
    const impl = mocks.clientQuery.getMockImplementation()!;
    let resolveBeta: ((value: unknown) => void) | undefined;
    mocks.clientQuery.mockImplementation(
      (doc: { kind?: string }, vars: { runId?: string; code?: string }) => {
        if (doc?.kind === 'snapshot' && vars.code === 'beta01') {
          return {
            toPromise: () =>
              new Promise((resolve) => {
                resolveBeta = resolve;
              }),
          };
        }
        return impl(doc, vars);
      },
    );
    renderExplore('/explore/snapshot/alpha01');
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });

    // → B (its lookup stays pending), then → bare /explore before it
    // resolves: the bare session keeps the plot the seed left behind.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await user.click(screen.getByRole('button', { name: 'bare' }));
    await waitFor(() => expect(locationText()).toBe('/explore'));

    // B's late commit lands now — the latest-code guard drops it: no strip,
    // no single-channel ego query, A's chips untouched.
    resolveBeta?.({ data: { plotSnapshot: SNAP_BETA }, error: undefined });
    // A macrotask boundary: every pending microtask (the .then chain) has
    // run by the assertions below.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(locationText()).toBe('/explore');
    expect(screen.queryByText('beta deck')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeInTheDocument();
    expect(
      mocks.fetchSeries.mock.calls.filter(
        ([channels]) => channels.length === 1 && channels[0].id === 'ch-ego',
      ),
    ).toHaveLength(0);

    // The dropped commit stored no record: the revisit re-seeds B — a
    // SECOND lookup (a stored record would re-apply without one).
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() => expect(snapshotCallsFor('beta01')).toHaveLength(2));
    resolveBeta?.({ data: { plotSnapshot: SNAP_BETA }, error: undefined });
    await waitFor(() => expect(strip()).toHaveTextContent('beta deck'));
  });
});

describe('Explore seed window busy rules (CR-2-2)', () => {
  it('plot operations stay disabled while a seed is in flight, and settle with it', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // Navigate to a code whose seed lookup stays pending: the seed
    // transition window is open (the plot still shows the live session's
    // channels until the seed commits). The window used to be opened by
    // capture's post-mutation push — capture is non-mutating now, so the
    // navigation opens it directly.
    const impl = mocks.clientQuery.getMockImplementation()!;
    let resolveSeed: ((value: unknown) => void) | undefined;
    mocks.clientQuery.mockImplementation(
      (doc: { kind?: string }, vars: { runId?: string; code?: string }) => {
        if (doc?.kind === 'snapshot' && vars.code === 'alpha01') {
          return {
            toPromise: () =>
              new Promise((resolve) => {
                resolveSeed = resolve;
              }),
          };
        }
        return impl(doc, vars);
      },
    );
    await user.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );

    // The window: capture, reload, and chip remove are all disabled — a
    // plot operation here would be overwritten by the seed that lands.
    const reload = screen.getByRole('button', {
      name: 'Reload at this range',
    });
    expect(reload).toBeDisabled();
    expect(snapshotButton()).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeDisabled();

    // The tree's add path stays enabled (guard + announce idiom): adding
    // during the window announces instead of racing the seed.
    await user.click(screen.getByRole('button', { name: 'Add ego to plot' }));
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Plot is updating'),
    );
    // Only the pre-navigation add queried the series.
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);

    // Settling the seed (not-found → a normal Explore) closes the window.
    resolveSeed?.({ data: { plotSnapshot: null }, error: undefined });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Snapshot not found — exploring live data',
    );
    expect(reload).toBeEnabled();
    expect(snapshotButton()).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeEnabled();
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
    mocks.zoomRange = [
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

// --- Round-4: the stale-drop status release + the unified seed-failure
// rollback (CR-3-1, CR-3-5). Adapted from the round-3 reviewer's repro
// (scratch copy, "REPRO"): the real-history navigation and the
// released-pending-promise mechanics are the point — a re-render with a
// new param would not exercise the refs, the generation guard, or the
// interleaving. -----------------------------------------------------------------

describe('Explore stale-drop status release (CR-3-1)', () => {
  it('a stale seed-series drop after a first-seed not-found landing settles the status — the workspace stays a normal, usable Explore', async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = { alpha01: { snapshot: SNAP_ALPHA } };
    // alpha01's series query stays pending until the test releases it.
    let resolveAlpha: ((v: SeriesResult[]) => void) | undefined;
    mocks.fetchSeries.mockImplementation(
      () =>
        new Promise<SeriesResult[]>((resolve) => {
          resolveAlpha = resolve;
        }),
    );
    renderExplore('/explore/snapshot/alpha01');
    // alpha01's lookup commits (strip shows) while its series query is in
    // flight: the channels are committed optimistically, seriesStatus is
    // 'loading', and no series has landed yet.
    await screen.findByRole('group', { name: 'Snapshot' });

    // Navigate to beta01 — no stored answer, default mocks.snapshot = null
    // → first-seed not-found landing — WHILE alpha01's series is in flight.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Snapshot not found',
    );

    // Release alpha01's in-flight series query: beta01's seed claimed a new
    // generation, so the commit is stale and is dropped without committing
    // status. The not-found landing must have settled the status already —
    // every exit path from a seed settles it.
    resolveAlpha?.(seriesFor([THRUST]));
    // A macrotask boundary: every pending microtask (the .then chain) has run.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // No stranded spinner: the polite region is the ONLY status element,
    // the empty-state placeholder is back, and the not-found callout still
    // names the detour. (Pre-fix: the dropped commit left seriesStatus at
    // 'loading' over the abandoned seed's channels — frozen spinner, no
    // placeholder, Reload/Snapshot disabled, surviving navigation to bare
    // /explore.)
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(
      screen.getByText('Drag a channel here, or select one and press +'),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Snapshot not found — exploring live data',
    );
    expect(screen.queryByText('plotted:')).toBeNull();

    // The idempotency guard no longer swallows a re-add: the abandoned
    // seed's channels were rolled back, so adding thrust queries again
    // (2 calls: the dropped seed + this add) and the chip lands.
    mocks.fetchSeries.mockImplementation(async (channels: PlotChannel[]) =>
      seriesFor(channels),
    );
    await user.click(
      screen.getByRole('button', { name: `Expand ${RUN_A.name}` }),
    );
    await screen.findByRole('button', { name: 'Add thrust to plot' });
    await user.click(
      screen.getByRole('button', { name: 'Add thrust to plot' }),
    );
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByRole('button', {
        name: 'Remove thrust (lbf) from plot',
      }),
    ).toBeInTheDocument();

    // The abandoned code's record is intact: Back re-applies alpha01 —
    // no second lookup, its chips return. The settle rolled back the
    // shared plot state, not the per-code outcome records.
    await user.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await screen.findByRole('button', { name: 'Remove ego from plot' });
    expect(strip()).toHaveTextContent('alpha deck');
    expect(snapshotCallsFor('alpha01')).toHaveLength(1);
  });
});

describe('Explore seed-failure rollback unification (CR-3-5)', () => {
  it('series failure on a first seed rolls back to EMPTY, not the prior state', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // The prior session's plot: thrust, settled (seriesStatus 'ok').
    mocks.snapshotByCode = { alpha01: { snapshot: SNAP_ALPHA } };
    mocks.fetchSeries.mockRejectedValue(new Error('boom'));
    await user.click(screen.getByRole('button', { name: 'alpha' }));

    // The loud callout names the problem and the strip stays (the citation
    // exists even though the data doesn't)…
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
    expect(strip()).toHaveTextContent('alpha deck');
    // …but the rollback lands on EMPTY, not the prior state: a failed seed
    // must never strand another session's — or another code's — plot state
    // under this URL. The workspace is a clean, fully usable Explore
    // (same semantics as the re-apply path's rollback).
    expect(
      screen.getByText('Drag a channel here, or select one and press +'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reload at this range' }),
    ).toBeDisabled();
  });
});

describe('Explore plot-op generation guard (CR-3-2)', () => {
  it('an add started on bare /explore does not commit over a seeded code the user navigated to mid-query', async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = { alpha01: { snapshot: SNAP_ALPHA } };
    // Two in-flight queries, keyed by shape: the add queries ONE channel,
    // alpha01's seed queries TWO (SNAP_ALPHA = thrust + ego).
    const pending = new Map<number, (v: SeriesResult[]) => void>();
    mocks.fetchSeries.mockImplementation((channels: PlotChannel[]) => {
      return new Promise<SeriesResult[]>((resolve) => {
        pending.set(channels.length, resolve);
      });
    });
    renderExplore();
    await expandRunA(user);

    // Add thrust on bare /explore — the query stays pending…
    await user.click(
      screen.getByRole('button', { name: 'Add thrust to plot' }),
    );
    await waitFor(() => expect(pending.has(1)).toBe(true));

    // …and the user navigates to alpha01 before it resolves. The seed
    // commits first (2-channel query, resolved here):
    await user.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await waitFor(() => expect(pending.has(2)).toBe(true));
    pending.get(2)?.(seriesFor(SNAP_ALPHA.channels.map((c) => ({ ...c }))));
    await screen.findByRole('button', { name: 'Remove ego from plot' });
    await screen.findByRole('button', {
      name: 'Remove thrust (lbf) from plot',
    });

    // Now the bare session's add resolves LATE. Its generation token is
    // superseded (alpha01's seed claimed a new generation), so the commit
    // is dropped silently: no state mutation, no announce — the current
    // route's state always wins. (Adds commit only on success, so a
    // dropped add simply commits nothing; a dropped remove must NOT roll
    // back the new state.)
    pending.get(1)?.(seriesFor([THRUST]));
    // A macrotask boundary, then past the announce() 60ms delay: a dropped
    // op announces nothing, ever.
    await new Promise((resolve) => setTimeout(resolve, 100));

    // alpha01's seeded state is untouched: both chips remain, the URL and
    // the strip are alpha01's, and the add's announcement never fires
    // under the wrong URL. Pre-fix the bare session's plot committed over
    // the seeded state ("Added … to plot" announced over the wrong
    // channels; the ego chip vanished).
    expect(locationText()).toBe('/explore/snapshot/alpha01');
    expect(strip()).toHaveTextContent('alpha deck');
    expect(
      screen.getByRole('button', { name: 'Remove ego from plot' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeInTheDocument();
    const politeRegion = () =>
      screen
        .getAllByRole('status')
        .find((el) => el.getAttribute('aria-live') === 'polite') as HTMLElement;
    expect(politeRegion()).not.toHaveTextContent('Added thrust to plot');
  });
});
