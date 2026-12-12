import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, act } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { installDrivableResizeObserver } from '@/test-utils/resizeObserver';

// Explore is a page, not a leaf component: the harness mocks its data edges
// the same way TelemetrySection.test.tsx mocks urql — the urql hook, the
// imperative client, and fetchSeries — and drives the real component logic
// (state machine, busy rules, announcements) against them. uPlot is
// stubbed at the module boundary (jsdom has no canvas); the fake models the
// real x-scale contract (the window lives on scales.x — the data extent when
// unzoomed, the seeded or user window when zoomed), which feeds the
// reload-at-range and capture tests, and records the creation-time window
// and setScale calls so the seed-viewport tests can assert the frozen zoom
// window rode the seeded plot's creation.

/** The fake uPlot's recorded surface — the tests' view of a created plot. */
interface PlotStub {
  /** The window the plot was CREATED with (its scales.x min/max) — null
   * when creation carried none (the plot opens on the data extent). */
  seedWindow: [number, number] | null;
  /** The live x-scale window — tests write it to simulate a user zoom;
   * the handle's getters and the reset path read/move it. */
  scales: { x: { min: number; max: number } };
  /** setScale() call count (x key). The component's sources: resetZoom,
   * the wheel-zoom handler, the stack's lens broadcast (setXWindow), and
   * the in-place swap's window restore. The two-row broadcast test asserts
   * it on the NON-triggering row, where the broadcast is the only source
   * that can move it. */
  setScaleCalls: number;
  /** The DOM container the plot was created in — rows own their
   * container, so tests resolve a row's CURRENT plot through it (a
   * recreation builds a new stub into the same element). */
  container?: HTMLElement;
  destroyed: boolean;
  /** The hook surface the component attaches at creation — the setCursor
   * hook is the dual-cursor path's real entry point: tests write `cursor`
   * and fire the hook exactly as uPlot's cursor plugin would. */
  opts: {
    hooks?: { setCursor?: ((u: PlotStub) => void)[] };
  };
  /** uPlot's cursor state (the plugin's own fields). */
  cursor: { idx: number | null; left: number | undefined };
  /** The stub's px↔data-x mapping through the LIVE window — the
   * dual-cursor pin parks the pointer through it (the hook reads the same
   * mapping back, so the parked time is exact whatever the plot width). */
  posToVal(pos: number, key: 'x'): number;
}

const mocks = vi.hoisted(() => ({
  runsState: {
    data: { runs: [] as { id: string; name: string }[] },
    error: undefined as Error | undefined,
    fetching: true,
  },
  clientQuery: vi.fn(),
  clientMutation: vi.fn(),
  fetchSeries: vi.fn(),
  // The plotSnapshot lookup's answer: null = unknown code; snapshotError =
  // a failed lookup (distinct from unknown).
  snapshot: null as unknown,
  snapshotError: undefined as Error | undefined,
  // Per-code lookup answers (the Back/Forward-between-codes tests): when
  // set, it overrides `snapshot` for the matching code.
  snapshotByCode: undefined as
    Record<string, { snapshot?: unknown; error?: Error }> | undefined,
  // The uPlot instances created during the test (the seed-zoom tests
  // assert the frozen window rode the seeded plot's creation, and the
  // zoom-to-fit parity test that the reset path reaches the seeded plot).
  graphs: [] as PlotStub[],
  // The plot containers the graphs were created in — the drivable
  // ResizeObserver defines clientWidth on them (the pixel-width source).
  containers: [] as HTMLElement[],
}));

vi.mock('urql', () => ({
  useQuery: () => [mocks.runsState, vi.fn()],
  // The nav's New Run action mutates the createRun document and the
  // account menu the token mutations; Explore's own surface never does.
  useMutation: () => [{ fetching: false }, vi.fn()],
}));

// The documents are distinguished by sentinel identity (the operations
// module is never parsed here — fetchSeries is stubbed, so seriesQuery's
// sentinel is inert).
vi.mock('@/api/operations', () => ({
  runsQuery: { kind: 'runs' },
  runQuery: { kind: 'run' },
  runStreamsQuery: { kind: 'streams' },
  runChannelsQuery: { kind: 'channels' },
  runReviewOffensesQuery: { kind: 'offenses' },
  seriesQuery: { kind: 'series' },
  plotSnapshotQuery: { kind: 'snapshot' },
  createPlotSnapshotDocument: { kind: 'createSnapshot' },
  // The tag feeds and the placement form's mutations (the nav's New Run
  // action reads the systems list and creates runs).
  annotationsQuery: { kind: 'annotations' },
  createAnnotationDocument: { kind: 'createAnnotation' },
  updateAnnotationDocument: { kind: 'updateAnnotation' },
  deleteAnnotationDocument: { kind: 'deleteAnnotation' },
  // The nav's New Run action reads the systems list and creates runs.
  systemsQuery: { kind: 'systems' },
  createRunDocument: { kind: 'createRun' },
  // The nav's account menu reads and mutates the API tokens; the nav's
  // me query drives the Admin tab's visibility (never for this posture).
  meQuery: { kind: 'me' },
  apiTokensQuery: { kind: 'apiTokens' },
  issueApiTokenDocument: { kind: 'issueApiToken' },
  revokeApiTokenDocument: { kind: 'revokeApiToken' },
}));

vi.mock('@/api/client', () => ({
  client: { query: mocks.clientQuery, mutation: mocks.clientMutation },
}));

vi.mock('@/api/timeseries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/timeseries')>();
  return { ...actual, fetchSeries: mocks.fetchSeries };
});

vi.mock('uplot', () => ({
  default: class FakeUPlot {
    // The component's tzDate option references the static; jsdom never
    // formats a tick, so identity is all the contract needs.
    static tzDate(d: Date): Date {
      return d;
    }

    seedWindow: [number, number] | null = null;
    scales: { x: { min: number; max: number } };
    setScaleCalls = 0;
    destroyed = false;
    container?: HTMLElement;
    opts: {
      scales?: { x?: { min?: number; max?: number } };
      hooks?: { setCursor?: ((u: PlotStub) => void)[] };
    };
    // The cursor plugin's state — tests write it to park the pointer, then
    // fire the setCursor hook (the dual-cursor pin).
    cursor = { idx: null as number | null, left: undefined as number | undefined };

    constructor(
      opts: {
        scales?: { x?: { min?: number; max?: number } };
        hooks?: { setCursor?: ((u: PlotStub) => void)[] };
      },
      data: (number | null)[][],
      container: HTMLElement,
    ) {
      this.opts = opts;
      this.container = container;
      // The window the plot was CREATED with: the seeded window when the
      // creation carried one (initialDateWindow rides scales.x), else the
      // data extent derived from the x column — the same lifecycle the
      // handle's "zoomed ⇔ window ≠ extent" derivation relies on. A NEW
      // plot starts from its own creation opts, so a recreation never
      // leaks the previous plot's window.
      const xs = data[0] as number[];
      const seed = opts?.scales?.x;
      this.seedWindow =
        seed?.min != null && seed?.max != null ? [seed.min, seed.max] : null;
      this.scales = {
        x: {
          min: seed?.min ?? xs[0],
          max: seed?.max ?? xs[xs.length - 1],
        },
      };
      mocks.containers.push(container);
      mocks.graphs.push(this);
    }

    setScale(key: 'x' | 'y', limits: { min: number; max: number }): void {
      // The component re-pins the y frame after an in-place swap; the stub
      // tracks the x window (and its call count) only.
      if (key === 'x') {
        this.scales.x = { min: limits.min, max: limits.max };
        this.setScaleCalls += 1;
      }
    }

    // The in-place swap: replace the data and re-range x over the new
    // grid's extent (uPlot's setData default scale reset) — the same view
    // a recreation would open at.
    setData(data: (number | null)[][]): void {
      const xs = data[0] as number[];
      this.scales.x = { min: xs[0], max: xs[xs.length - 1] };
    }

    // The scale math the component's wheel-zoom handler reads (the plot's
    // own stub carries the same contract): jsdom reports no layout, so the
    // plot area's width falls back to the resize-driven 900 the tests use.
    rect = { left: 0, top: 0 };

    private plotWidth(): number {
      return this.container?.clientWidth || 900;
    }

    valToPos(val: number, _key: 'x'): number {
      const { min, max } = this.scales.x;
      return ((val - min) / (max - min)) * this.plotWidth();
    }

    posToVal(pos: number, _key: 'x'): number {
      const { min, max } = this.scales.x;
      return min + (pos / this.plotWidth()) * (max - min);
    }

    setSize(): void {}

    destroy(): void {
      this.destroyed = true;
    }
  },
}));

// --- Drivable ResizeObserver (plot-resolution D1) -----------------------------
// The shared idiom lives in src/test-utils/resizeObserver.ts (review CR-2-3):
// it replaces the no-op global with a recording stub and drives the real
// callback inside act() (review CR-2-1), against this suite's latest mock
// container. Without a resize the width stays unmeasured (null) and live
// queries fall back to DEFAULT_BUCKETS — the pre-measurement behavior the
// other tests in this file pin.
const { resizeTo, observers } = installDrivableResizeObserver(
  () => mocks.containers[mocks.containers.length - 1],
);

// --- Fixtures ------------------------------------------------------------------

const RUN_A = { id: 'run-a', name: 'Static Fire #7' };
const RUN_B = { id: 'run-b', name: 'Hot Fire #12' };

// Run A is a legacy-style run in the tree's eyes: ONE implicit '' stream
// (D7) whose channels render directly under the run row. The implicit
// stream's id is what the lazy channels fetch carries as streamId.
const IMPLICIT_A = { id: 'stream-a', label: '' };

// The channel rows carry the D6 catalog shape the tree reads: qualifiedName
// (== name for implicit-stream rows) and the owning stream.
// Thrust is a FAST channel (~100 ms sample interval): the map-zoom re-query
// tests need data that can carry pixel-density zoom — the density floor caps
// every query at the sample interval, so a 1 Hz channel saturates at the
// full run's resolution and never re-queries deeper. EGO_ROW keeps the 1 Hz
// shape for the density-floor tests.
const THRUST_ROW = {
  id: 'ch-thrust',
  name: 'thrust',
  qualifiedName: 'thrust',
  stream: IMPLICIT_A,
  unit: 'lbf',
  sourceColumn: 'thrust [lbf]',
  rowCount: 6000,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
};
const EGO_ROW = {
  id: 'ch-ego',
  name: 'ego',
  qualifiedName: 'ego',
  stream: IMPLICIT_A,
  unit: null,
  sourceColumn: 'ego',
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
};

/**
 * The snapshot shape of a catalog row. Snapshots carry NO hierarchy fields
 * (qualifiedName, stream — PlotSnapshotChannel predates them) and
 * toPlotChannels copies the frozen rows verbatim, so seed-path fetchSeries
 * assertions must expect THIS shape. Add-path calls carry the tree row
 * as-is (extra fields included) — that is why THRUST/EGO_ROW spreads work
 * for adds but not for seeds.
 */
const frozenRow = (
  row: Omit<PlotChannel, 'runId' | 'runName'>,
): PlotChannel => ({
  id: row.id,
  name: row.name,
  unit: row.unit,
  sourceColumn: row.sourceColumn,
  rowCount: row.rowCount,
  tsMin: row.tsMin,
  tsMax: row.tsMax,
  runId: RUN_A.id,
  runName: RUN_A.name,
});

const THRUST: PlotChannel = {
  ...THRUST_ROW,
  runId: RUN_A.id,
  runName: RUN_A.name,
};

const seriesFor = (channels: PlotChannel[]): SeriesResult[] =>
  channels.map((c) => {
    const lo = Date.parse(c.tsMin ?? '2026-12-01T00:00:00Z') / 1000;
    const hi = Date.parse(c.tsMax ?? '2026-12-01T00:09:59Z') / 1000;
    return {
      channel: { id: c.id, name: c.name, unit: c.unit },
      // The series covers the channel's catalog span: the plot anchors its
      // lens extent on the union of the channels' bounds (map-zoom
      // amendment A1), so a mock spanning less would read as a zoomed lens.
      timestamps: [lo, hi],
      values: [1, 2],
      valuesMin: [0, 1],
      valuesMax: [2, 3],
    };
  });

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

/** The plot pane (the row stack's section landmark). */
const plotPane = () => screen.getByRole('region', { name: 'Plot' });

/**
 * Drive the strip observers' ResizeObserver with a width so the shared
 * axis renders the lens's labels. The drivable resize fires EMPTY entries
 * (O7), which leaves an entries-reading observer at width 0 and label-less;
 * the axis strip and the run navigator are the lens's consumers, so their
 * labels/brush are the observable for "the lens state". The plot observers
 * ignore the entry (they read clientWidth), so firing them all is safe.
 */
const driveStrip = (width = 800) =>
  act(() => {
    for (const observer of observers) {
      observer.callback(
        [{ contentRect: { width } } as unknown as ResizeObserverEntry],
        observer,
      );
    }
  });
const stripLabels = () =>
  screen.getByTestId('stack-time-axis').textContent ?? '';

/**
 * The add paths that survive the tree's trailing-widget removal (A2):
 * focus the channel's tree row and press Enter — the keyboard activate()
 * path (US-ts.plot). The inspector's button is the other single-channel
 * path; the drag path is covered by the drop-target tests.
 */
async function addChannelViaTree(
  user: ReturnType<typeof userEvent.setup>,
  treeName: string,
) {
  await user.click(screen.getByRole('treeitem', { name: treeName }));
  await user.keyboard('{Enter}');
}

/**
 * Convergence: the channel's legend label inside the plot pane (the row
 * stack renders seriesLabels; the tree's own rows carry the same text, so
 * the query is scoped to the pane).
 */
async function expectPlotted(label: string) {
  await within(plotPane()).findByText(label);
}

function queryPlotted(label: string) {
  return within(plotPane()).queryByText(label);
}

/** The row surface carrying a channel's legend label. */
function rowFor(label: string): HTMLElement {
  const legend = within(plotPane()).getByText(label);
  const row = legend.closest('[data-row-id]');
  if (!(row instanceof HTMLElement)) {
    throw new Error(`no row found for legend ${label}`);
  }
  return row;
}

/**
 * The row's CURRENT plot stub. Graph indexes lie: a recreation builds a
 * new stub into the same container (the in-place swap keeps it, a layout
 * change replaces it), so the row's live plot is the LATEST stub created
 * in its container.
 */
function currentPlotFor(row: HTMLElement): PlotStub {
  const match = [...mocks.graphs]
    .reverse()
    .find((g) => g.container != null && row.contains(g.container));
  if (!match) throw new Error('no plot found for the row');
  return match;
}

/** The row's × control (every row carries the same label). */
function rowRemoveButton(label: string) {
  return within(rowFor(label)).getByRole('button', {
    name: 'Remove this row from the plot',
  });
}

/** Remove the row carrying a channel's legend (the row's × control). */
async function removeRowFor(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  await user.click(rowRemoveButton(label));
}

/**
 * Bring run A's channels on screen. Under D11 scoping the bare tree is
 * EMPTY, so the helper walks the real user flow: the selector dialog adds
 * run A to scope, then the run row's caret expands it through the lazy
 * path (streams skeleton → implicit stream's channels). Convergence is the
 * thrust tree row — exactly what the tests below drive next.
 */
async function expandRunA(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole('button', { name: 'Add run to explore' }),
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Add runs to explore',
  });
  await user.click(
    within(dialog).getByRole('checkbox', { name: RUN_A.name }),
  );
  // jsdom does not activate submit buttons on click (the documented
  // quirk — see RunSelectorDialog.test.tsx): submit the form directly.
  fireEvent.submit(dialog.querySelector('form')!);
  await screen.findByRole('button', { name: `Expand ${RUN_A.name}` });
  await user.click(screen.getByRole('button', { name: `Expand ${RUN_A.name}` }));
  await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
}

async function addThrust(user: ReturnType<typeof userEvent.setup>) {
  await addChannelViaTree(user, 'thrust (lbf)');
  await expectPlotted('thrust (lbf)');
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
  mocks.snapshot = null;
  mocks.snapshotError = undefined;
  mocks.snapshotByCode = undefined;
  mocks.graphs.length = 0;
  mocks.containers.length = 0;
  observers.length = 0;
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
        if (doc?.kind === 'streams') {
          // The tree skeleton (D7): run A is a legacy-style run — one
          // implicit '' stream carrying both channels; run B has none
          // (the server hides zero-channel streams, so an empty skeleton
          // renders the "no channels" leaf).
          return Promise.resolve({
            data: {
              runStreams:
                vars.runId === RUN_A.id
                  ? [{ id: IMPLICIT_A.id, label: '', channelCount: 2 }]
                  : [],
            },
            error: undefined,
          });
        }
        if (doc?.kind === 'run') {
          // The selector dialog's detail loader (loadRunDetails) — the
          // tests here never preview a run; a null run keeps the panel's
          // error state quiet instead of tripping an unexpected kind.
          return Promise.resolve({ data: { run: null }, error: undefined });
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
    await addChannelViaTree(user, 'thrust (lbf)');
    await waitFor(() => expect(snapshotButton()).toBeDisabled());
    resolveSeries?.(seriesFor([THRUST]));

    await expectPlotted('thrust (lbf)');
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
        from: '2026-12-01T00:00:00.000000Z',
        to: '2026-12-01T00:09:59.000000Z',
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
    // The confirmation popover (round 6 — replaces the provenance strip):
    // it appears anchored to the button with the Copy-link row…
    const popover = await screen.findByRole('dialog', {
      name: 'Snapshot captured',
    });
    expect(popover).toHaveTextContent('Snapshot created — link copied');
    // …and the row re-copies the URL (the convenience path; the refused-
    // clipboard fallback is its own test).
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenNthCalledWith(
      2,
      `${window.location.origin}/explore/snapshot/abc234def`,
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

    // The popover re-shows with the LATEST capture: its Copy-link row
    // re-copies the second link (round 6 — "re-anchors to the latest").
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3));
    expect(writeText).toHaveBeenNthCalledWith(
      3,
      `${window.location.origin}/explore/snapshot/code0002`,
    );
  });

  it('the confirmation popover dismisses on Escape and on click-away', async () => {
    const user = userEvent.setup();
    stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    mocks.clientMutation.mockImplementation(() => ({
      toPromise: () =>
        Promise.resolve({
          data: { createPlotSnapshot: { code: 'disp0001' } },
          error: undefined,
        }),
    }));

    await user.click(snapshotButton());
    const popover = await screen.findByRole('dialog', {
      name: 'Snapshot captured',
    });
    expect(popover).toBeVisible();

    // Escape dismisses (focus had moved into the popover on open).
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Snapshot captured' }),
      ).toBeNull(),
    );

    // A repeat capture re-shows it; a click-away (any pointerdown outside
    // the popover) dismisses it too.
    await user.click(snapshotButton());
    await screen.findByRole('dialog', { name: 'Snapshot captured' });
    await user.click(screen.getByRole('region', { name: 'Plot' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Snapshot captured' }),
      ).toBeNull(),
    );
  });

  it('zoomed capture carries the QUERIED range + the visible window as zoomFrom/zoomTo', async () => {
    const user = userEvent.setup();
    stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // The user has zoomed into a sub-range of the committed one: the
    // plot's x-scale window differs from the data extent, so the
    // handle's "zoomed" derivation reports it.
    mocks.graphs[mocks.graphs.length - 1].scales.x = {
      min: Date.parse('2026-12-01T00:02:00Z'),
      max: Date.parse('2026-12-01T00:04:00Z'),
    };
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
        from: '2026-12-01T00:00:00.000000Z',
        to: '2026-12-01T00:09:59.000000Z',
        buckets: 1200,
        zoomFrom: '2026-12-01T00:02:00.000000Z',
        zoomTo: '2026-12-01T00:04:00.000000Z',
      },
    });
    // Non-mutating here too: the user stays on the live page.
    expect(locationText()).toBe('/explore');
  });

  it('clipboard refused: the popover wording + the Copy-link row are the fallback', async () => {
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
        'Snapshot created — use Copy link in the popover',
      ),
    );
    // The popover confirms WITHOUT the "link copied" wording, and the
    // Copy-link row is the fallback: clicking it retries the write —
    // refused again, so the URL drops into a selectable read-only field
    // (the strip's fallback idiom, carried over).
    const popover = await screen.findByRole('dialog', {
      name: 'Snapshot captured',
    });
    expect(popover).toHaveTextContent('Snapshot created');
    expect(popover).not.toHaveTextContent('link copied');
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    const field = await screen.findByRole('textbox', {
      name: 'Snapshot link',
    });
    expect(field).toHaveValue(
      `${window.location.origin}/explore/snapshot/zz99`,
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Copy unavailable'),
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
    await expectPlotted('ego');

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
  createdAt: '2026-12-05T08:00:00.000Z',
  from: '2026-12-01T00:00:00Z',
  to: '2026-12-01T00:09:59Z',
  buckets: 300,
  zoomFrom: null,
  zoomTo: null,
  channels: [
    // The frozen shape is exactly PlotChannel minus the run pair — the D6
    // hierarchy fields (qualifiedName, stream) are NOT part of a snapshot,
    // and toPlotChannels copies the frozen rows verbatim, so these are the
    // exact objects the seed's fetchSeries call carries.
    {
      id: 'ch-thrust',
      name: 'thrust',
      unit: 'lbf',
      sourceColumn: 'thrust [lbf]',
      rowCount: 6000,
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
  // The frozen tag set (annotations design D3): this fixture's capture
  // predates tags, so it carries the empty set — old snapshots' shape.
  tags: [],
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
        frozenRow(THRUST_ROW),
        frozenRow(EGO_ROW),
      ],
      { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:09:59Z' },
      300,
    );

    // The row legends label from the frozen rows. The frozen buckets/range
    // themselves are proven by the fetchSeries assertion above — no header
    // caption repeats them.
    await expectPlotted('thrust (lbf)');
    expect(queryPlotted('ego')).not.toBeNull();

    // Round 6: NO snapshot-specific chrome — the seeded view is
    // indistinguishable from a self-built session (the URL in the address
    // bar is the only provenance). The strip is gone; nothing replaces it.
    expect(screen.queryByRole('group', { name: 'Snapshot' })).toBeNull();

    // Unzoomed capture: no initial viewport is applied — every plot
    // created opens on the plain queried range (the zoom fields are
    // absent, so the frozen-window path never engages).
    expect(mocks.graphs.length).toBeGreaterThan(0);
    expect(mocks.graphs.every((g) => g.seedWindow === null)).toBe(true);
  });

  it('seeds zoomed: the frozen zoom window becomes the initial viewport (D7 zoom refinement)', async () => {
    mocks.snapshot = {
      ...FROZEN,
      code: 'zoomed01',
      zoomFrom: '2026-12-01T00:02:00Z',
      zoomTo: '2026-12-01T00:04:00Z',
    };
    renderExplore('/explore/snapshot/zoomed01');

    await expectPlotted('thrust (lbf)');
    // The seed re-queries with the captured QUERIED parameters — the
    // viewport is a lens on top of the query, never a replacement for it.
    expect(mocks.fetchSeries).toHaveBeenCalledWith(
      [
        frozenRow(THRUST_ROW),
        frozenRow(EGO_ROW),
      ],
      { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:09:59Z' },
      300,
    );

    // …and the seeded plot was created zoomed to the frozen window:
    // uPlot's scale window is per-creation (it rides the opts), so the
    // window has to ride the (re)creation — the TimeseriesPlot prop,
    // committed in the same batch as the series.
    const graph = mocks.graphs[mocks.graphs.length - 1];
    expect(graph.seedWindow).toEqual([
      Date.parse('2026-12-01T00:02:00Z'),
      Date.parse('2026-12-01T00:04:00Z'),
    ]);
  });

  it('the seeded zoom is one-shot for existing rows; a row the add creates inherits the stack view (CR-6-1 + CDR item 7)', async () => {
    mocks.snapshot = {
      ...FROZEN,
      code: 'zoomclear',
      zoomFrom: '2026-12-01T00:02:00Z',
      zoomTo: '2026-12-01T00:04:00Z',
    };
    renderExplore('/explore/snapshot/zoomclear');
    const user = userEvent.setup();
    await expectPlotted('thrust (lbf)');
    // The seed's recreation rode the frozen window into creation.
    expect(mocks.graphs[mocks.graphs.length - 1].seedWindow).toEqual([
      Date.parse('2026-12-01T00:02:00Z'),
      Date.parse('2026-12-01T00:04:00Z'),
    ]);

    // The operation: add ego through the tree — it is already in the
    // seeded row, so the move takes it out to its own row, and the seeded
    // row's layout change recreates its plot. (The seed scopes run A but
    // leaves the tree collapsed — expand it first, through the lazy path.)
    await user.click(
      screen.getByRole('button', { name: `Expand ${RUN_A.name}` }),
    );
    await screen.findByRole('treeitem', { name: 'ego' });
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');

    // The seeded row's OWN recreation opens unzoomed: the frozen window
    // is a one-shot initial viewport — no later recreation of an existing
    // row ever re-applies it (no stale zoom, CR-6-1).
    expect(currentPlotFor(rowFor('thrust (lbf)')).seedWindow).toBeNull();

    // …but the row the ADD creates opens at the stack's view (CDR item
    // 7): no zoom has settled since the seed, so the view IS the seeded
    // window — the new row matches what the stack was showing instead of
    // dropping to the queried extent.
    expect(currentPlotFor(rowFor('ego')).seedWindow).toEqual([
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
    await expectPlotted('thrust (lbf)');

    expect(mocks.fetchSeries).toHaveBeenCalledWith(
      [
        frozenRow(THRUST_ROW),
        frozenRow(EGO_ROW),
      ],
      { from: '2026-12-01T00:00:00.123Z', to: '2026-12-01T00:09:59.456Z' },
      300,
    );
    const graph = mocks.graphs[mocks.graphs.length - 1];
    expect(graph.seedWindow).toEqual([
      Date.parse('2026-12-01T00:02:00.789Z'),
      Date.parse('2026-12-01T00:04:00.321Z'),
    ]);
  });

  it('Zoom to Fit reaches the seeded graph — the session then behaves like a normal Explore (D7 parity)', async () => {
    const user = userEvent.setup();
    mocks.snapshot = {
      ...FROZEN,
      code: 'zoomed01',
      zoomFrom: '2026-12-01T00:02:00Z',
      zoomTo: '2026-12-01T00:04:00Z',
    };
    renderExplore('/explore/snapshot/zoomed01');
    await expectPlotted('thrust (lbf)');
    const seriesCalls = mocks.fetchSeries.mock.calls.length;

    // The seeded session opens zoomed (the window rode the plot's
    // creation)…
    const graph = mocks.graphs[mocks.graphs.length - 1];
    expect(graph.seedWindow).toEqual([
      Date.parse('2026-12-01T00:02:00Z'),
      Date.parse('2026-12-01T00:04:00Z'),
    ]);
    expect(graph.setScaleCalls).toBe(0);

    // …and Zoom to Fit is the ordinary reset on THAT plot: it sets the x
    // scale back to the data extent, which for the bucketed axis is the
    // queried range — the plot's own range — the same behavior the
    // capturing user has. The fake models the call and the wiring; the
    // window-is-the-extent parity itself is the handle's derivation,
    // pinned in the TimeseriesPlot suite.
    await user.click(screen.getByRole('button', { name: 'Zoom to Fit' }));
    expect(graph.setScaleCalls).toBe(1);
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
    // The loud state announces politely too (CR-2-8 — the capture/lookup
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

  it('series failure on seed: loud callout, plot rolls back to empty', async () => {
    mocks.snapshot = FROZEN;
    mocks.fetchSeries.mockRejectedValue(
      new Error('channel not found: ch-thrust'),
    );
    renderExplore('/explore/snapshot/frozen01');

    // The server's message reaches the plot-pane callout (D2's loud
    // failure): the seed's row rolls back to empty, so the session-level
    // callout is the loud surface.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'channel not found: ch-thrust',
    );
    // The seeded channels roll back — no stranded, unremovable rows.
    expect(screen.getByText(/Drag a channel here/)).toBeInTheDocument();
  });

  it('capture from a seeded session branches to a NEW code (baseline untouched)', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01');
    await expectPlotted('thrust (lbf)');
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
    // The mutation carried the seeded session's flat definition — the
    // channel list in row order and the frozen range, with the bucket
    // count the seeded row actually queried (the stored 300 — a re-capture
    // of an untouched session keeps the cited resolution; unzoomed, so no
    // zoom fields: the seeded session never zoomed on its own).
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
    // The baseline session is untouched: the user stays on it, the rows
    // intact (the branch exists as a new snapshot, never an edit). The
    // popover confirms the new capture — the baseline page keeps its own
    // (chrome-free) look.
    expect(locationText()).toBe('/explore/snapshot/frozen01');
    expect(queryPlotted('thrust (lbf)')).not.toBeNull();
    expect(screen.queryByRole('group', { name: 'Snapshot' })).toBeNull();
  });
});

// --- Pixel-derived buckets (plot-resolution D1/D6) -----------------------------

describe('Explore pixel-derived bucket count (D1/D6)', () => {
  it('the first query falls back to the default; later live queries derive from the measured width', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // The FIRST query runs before any plot exists — no width to measure,
    // so the schema default is the fallback (D1's pre-measurement case).
    expect(mocks.fetchSeries.mock.calls[0][2]).toBe(1200);

    // The plot is mounted now; a resize reports its width upward…
    resizeTo(800);

    // …and the next live query — a channel add — derives from it. The add
    // fans out over BOTH rows (the new ego row and the thrust row whose
    // queried range the union re-affirms): each row's count is
    // density-capped at its OWN channels' finest interval — the fast row
    // takes the 800-pixel width, the 1 Hz row caps at its 599 one-second
    // buckets the span can fill.
    await addChannelViaTree(user, 'ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));
    expect(mocks.fetchSeries.mock.calls[1][2]).toBe(800);
    expect(mocks.fetchSeries.mock.calls[2][2]).toBe(599);
  });

  it('"Refresh" re-queries at the pixel-derived count (D1/D7)', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(750);

    // The second call site that silently defaulted to 1200 before this
    // slice: the zoom re-query now carries the measured width — a sub-second
    // window on it resolves below the old 1 s floor (D7).
    await user.click(
      screen.getByRole('button', { name: 'Refresh' }),
    );
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(2));
    expect(mocks.fetchSeries.mock.calls[1][2]).toBe(750);
  });

  it('the seed path replays the STORED count; later live queries derive from width (D6 hybrid)', async () => {
    const user = userEvent.setup();
    mocks.snapshot = FROZEN; // buckets: 300 — both channels frozen in
    renderExplore('/explore/snapshot/frozen01');
    await expectPlotted('thrust (lbf)');

    // The seed's re-query carries the snapshot's STORED count — the
    // recipient's window size must not alter the cited resolution.
    expect(mocks.fetchSeries.mock.calls[0][2]).toBe(300);

    // A later live query on the seeded session derives from the
    // recipient's measured width instead (the hybrid's live half).
    resizeTo(640);
    await user.click(
      screen.getByRole('button', { name: 'Refresh' }),
    );
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(2));
    expect(mocks.fetchSeries.mock.calls[1][2]).toBe(640);
  });

  it('a live capture freezes the pixel-derived count (the committed triple)', async () => {
    const user = userEvent.setup();
    stubClipboard();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');

    let mutationVars: unknown;
    mocks.clientMutation.mockImplementation(
      (_doc: { kind?: string }, vars: unknown) => {
        mutationVars = vars;
        return {
          toPromise: () =>
            Promise.resolve({
              data: { createPlotSnapshot: { code: 'pxl001' } },
              error: undefined,
            }),
        };
      },
    );
    await user.click(snapshotButton());

    // The capture's buckets derive from the FLAT set at the measured
    // width — the 900 the pixels carry, not the first add's 1200
    // fallback: the committed (channels, range, buckets) definition moves
    // with the stack.
    await waitFor(() => expect(mutationVars).toBeDefined());
    expect(mutationVars).toStrictEqual({
      input: {
        channelIds: ['ch-thrust', 'ch-ego'],
        from: '2026-12-01T00:00:00.000000Z',
        to: '2026-12-01T00:09:59.000000Z',
        buckets: 900,
      },
    });
  });
});

describe('Explore map-zoom re-query (amendment A1)', () => {
  it('re-queries automatically when a settled zoom resolves to a different bucket width', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));
    const first = mocks.fetchSeries.mock.calls[0] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];

    // Five wheel notches at the plot center: the window shrinks to ~47% of
    // the span, well outside the deadband. The settle debounce then reports
    // the window upward and the re-query fires WITHOUT any click.
    const container = mocks.containers[mocks.containers.length - 1];
    for (let i = 0; i < 5; i++) {
      container.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    // The settle debounce is half a second: the waitFor window must
    // outlast it (the re-query fires ~500 ms after the last notch).
    await waitFor(
      () => expect(mocks.fetchSeries).toHaveBeenCalledTimes(2),
      { timeout: 3000 },
    );
    const second = mocks.fetchSeries.mock.calls[1] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];
    expect(Date.parse(second[1].from)).toBeGreaterThan(Date.parse(first[1].from));
    expect(Date.parse(second[1].to)).toBeLessThan(Date.parse(first[1].to));
    // The re-query carries the pixel-derived count of the measured width.
    expect(second[2]).toBe(900);
  });

  it('a settled zoom on one row broadcasts the lens to the stack and re-queries only the triggering set', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    // The ego add creates the second row; the fan-out re-queries BOTH
    // rows at the measured width (thrust takes 900, ego caps at its 1 Hz
    // floor of 599).
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    // Indexes lie: adding a row re-computes every row's channels memo,
    // and the plot's build effect runs on channels identity — the thrust
    // plot is RECREATED when the ego row joins (the stub's own contract:
    // a new plot starts from its creation opts). Resolve each row's
    // CURRENT plot through its container instead. The ego plot's scale
    // has not moved — creation carries the window, and its fan-out data
    // lands through the in-place swap's direct re-range.
    const currentPlot = (row: HTMLElement): PlotStub => {
      const match = [...mocks.graphs]
        .reverse()
        .find((g) => g.container != null && row.contains(g.container));
      if (!match) throw new Error('no plot found for the row');
      return match;
    };
    const thrustPlot = currentPlot(rowFor('thrust (lbf)'));
    const egoPlot = currentPlot(rowFor('ego'));
    expect(egoPlot.setScaleCalls).toBe(0);
    const prev = mocks.fetchSeries.mock.calls[1] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];

    // Five notches on the THRUST row's plot: the window shrinks well
    // outside the deadband and the settle debounce reports the lens
    // upward — a gesture on any single row drives the whole stack.
    const container = thrustPlot.container!;
    for (let i = 0; i < 5; i++) {
      container.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(4), {
      timeout: 3000,
    });
    // The triggering set: only the thrust row re-queried — the ego row's
    // committed width IS its density floor (1 Hz data cannot resolve the
    // finer window), so it burns no query.
    const fourth = mocks.fetchSeries.mock.calls[3] as unknown as [
      { id: string }[],
      { from: string; to: string },
      number,
    ];
    expect(fourth[0].map((c) => c.id)).toEqual(['ch-thrust']);
    expect(Date.parse(fourth[1].from)).toBeGreaterThan(
      Date.parse(prev[1].from),
    );
    // The visual lens is shared even where the data lens is not
    // re-queried: the ego row's plot took the window through the
    // broadcasts (setXWindow -> setScale). Item 13's live sync makes this
    // TWO: the interim report during the gesture — the five synchronous
    // notches coalesce into ONE rAF-throttled broadcast — AND the settle's
    // idempotent catch-up. The triggering row's own wheel had already moved
    // its scale, so its counter is not the assertion.
    expect(egoPlot.setScaleCalls).toBe(2);
    expect(
      Math.abs(egoPlot.scales.x.min - Date.parse(fourth[1].from)),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(egoPlot.scales.x.max - Date.parse(fourth[1].to)),
    ).toBeLessThanOrEqual(2);
  });

  it('a settle that triggers no re-query still broadcasts the lens — the stack stays aligned past the density floor', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    const currentPlot = (row: HTMLElement): PlotStub => {
      const match = [...mocks.graphs]
        .reverse()
        .find((g) => g.container != null && row.contains(g.container));
      if (!match) throw new Error('no plot found for the row');
      return match;
    };
    const thrustPlot = currentPlot(rowFor('thrust (lbf)'));
    const egoPlot = currentPlot(rowFor('ego'));

    // A small notch on the SATURATED (1 Hz) ego row: the required width
    // never beats its sample interval, and the thrust row's bucket width
    // moves 0.3% — inside the 2% deadband — so no row triggers and no
    // query fires. The settle's VISUAL half must still land: the other
    // row takes the window, or the stack stops following the moment the
    // zooming row saturates (CDR feedback #4 — the deadband gates the
    // re-query, never the alignment).
    const before = { ...egoPlot.scales.x };
    const container = egoPlot.container!;
    container.dispatchEvent(
      new WheelEvent('wheel', {
        ctrlKey: true,
        deltaY: -2,
        deltaMode: 0,
        clientX: 450,
        clientY: 100,
        cancelable: true,
        bubbles: true,
      }),
    );
    // The wait outlasts the half-second settle: the count proves the
    // deadband held by the time the broadcast is checked.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(3);
    // The notch narrowed the ego row's window…
    expect(egoPlot.scales.x.max - egoPlot.scales.x.min).toBeLessThan(
      before.max - before.min,
    );
    // …and the thrust row took exactly it through the broadcast, even
    // though the settle triggered no re-query.
    expect(thrustPlot.scales.x).toEqual(egoPlot.scales.x);
  });

  it('an interim wheel event broadcasts the window to the other rows before any settle fires (CDR item 13)', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    const thrustPlot = currentPlotFor(rowFor('thrust (lbf)'));
    const egoPlot = currentPlotFor(rowFor('ego'));
    const baseline = egoPlot.setScaleCalls;

    // One small notch on the thrust row — inside the deadband, so the settle
    // triggers no re-query. The INTERIM report rides the event itself: the
    // ego row takes the window before the half-second settle could fire. The
    // waitFor window (400ms) is shorter than the settle's 500ms debounce, so
    // resolving on it proves the broadcast was the interim, not the settle.
    const container = thrustPlot.container!;
    container.dispatchEvent(
      new WheelEvent('wheel', {
        ctrlKey: true,
        deltaY: -2,
        deltaMode: 0,
        clientX: 450,
        clientY: 100,
        cancelable: true,
        bubbles: true,
      }),
    );
    await waitFor(
      () => expect(egoPlot.setScaleCalls).toBeGreaterThan(baseline),
      { timeout: 400 },
    );
    // The live broadcast landed the notched window on the ego row directly —
    // no settle, no re-query (the query count is unchanged).
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(3);
    expect(
      Math.abs(egoPlot.scales.x.min - thrustPlot.scales.x.min),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(egoPlot.scales.x.max - thrustPlot.scales.x.max),
    ).toBeLessThanOrEqual(2);
  });

  it('a settle during an in-flight re-query still broadcasts its lens, and the landing keeps the newer window', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    const currentPlot = (row: HTMLElement): PlotStub => {
      const match = [...mocks.graphs]
        .reverse()
        .find((g) => g.container != null && row.contains(g.container));
      if (!match) throw new Error('no plot found for the row');
      return match;
    };
    const thrustPlot = currentPlot(rowFor('thrust (lbf)'));
    const egoPlot = currentPlot(rowFor('ego'));

    // The settle re-query (the first call after this override) stays
    // pending: the busy window it opens is the race's stage — a second
    // gesture settles INSIDE it.
    const realFetch = mocks.fetchSeries.getMockImplementation();
    let releaseRequery: ((v: SeriesResult[]) => void) | undefined;
    let callIndex = 0;
    mocks.fetchSeries.mockImplementation(
      (channels: PlotChannel[], range: { from: string; to: string }, buckets: number) => {
        callIndex += 1;
        if (callIndex === 1) {
          return new Promise<SeriesResult[]>((resolve) => {
            releaseRequery = resolve;
          });
        }
        return realFetch?.(channels, range, buckets);
      },
    );

    const container = thrustPlot.container!;
    const notch = () => {
      container.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    };
    // Gesture 1: deep enough to trigger — its re-query goes pending.
    for (let i = 0; i < 5; i++) notch();
    await waitFor(() => expect(callIndex).toBe(1), { timeout: 3000 });
    // Gesture 2 (deeper) settles while the re-query is in flight: the busy
    // guard skips its RE-QUERY (not queued — the next gesture reports
    // again), but its VISUAL half must land: the other row takes the
    // deeper window, or the stack stops following mid-zoom (CDR #4's
    // busy-skip suspect).
    for (let i = 0; i < 5; i++) notch();
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(callIndex).toBe(1); // the second settle burned no query
    const deep = { ...thrustPlot.scales.x };
    expect(egoPlot.scales.x).toEqual(deep);

    // The pending re-query lands UNDER the deeper window: the swap keeps
    // the live window (data, not viewport — the landing never snaps the
    // zoom back), and the stack stays aligned on the newer lens.
    releaseRequery?.(seriesFor([THRUST]));
    // A macrotask boundary: the landing's commit has flushed — the busy
    // window is over and the swap's scale writes (setData's reset, then
    // the window restore) have run — so the window reads below are the
    // post-landing truth, not a pre-effect one.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(rowRemoveButton('thrust (lbf)')).toBeEnabled();
    expect(thrustPlot.scales.x).toEqual(deep);
    expect(egoPlot.scales.x).toEqual(deep);
  });

  it('leaves the committed query alone for a sub-deadband notch', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));

    // A two-pixel notch resolves to a 0.3% bucket-width change: inside the
    // 2% deadband, so the settle report must NOT burn a query (an
    // accidental notch or a sub-pixel resize stays a pure lens). The wait
    // outlasts the half-second settle so the decision has actually been
    // made when the count is checked.
    const container = mocks.containers[mocks.containers.length - 1];
    container.dispatchEvent(
      new WheelEvent('wheel', {
        ctrlKey: true,
        deltaY: -2,
        deltaMode: 0,
        clientX: 450,
        clientY: 100,
        cancelable: true,
        bubbles: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);
  });

  it('caps the bucket count at the sample density; a saturated zoom-in burns no query', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    // ego is the 1 Hz channel (600 samples over 599 s) — the density
    // floor's textbook case.
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');

    // The first query ran pre-measurement (the 1200 fallback): the cap
    // trims it to the 599 one-second buckets the span can actually fill —
    // finer buckets would come back EMPTY (null gaps, not detail).
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));
    expect(mocks.fetchSeries.mock.calls[0][2]).toBe(599);

    resizeTo(900);
    // Five notches: the window shrinks to ~47% and the pixels want ~314 ms
    // buckets — but the data is 1 Hz, so the floor-aware deadband compares
    // the EFFECTIVE required width (never finer than the sample interval,
    // the width the capped query would run at anyway) and holds. A
    // re-query here would buy empty buckets — the fragmentation the floor
    // removes.
    const container = mocks.containers[mocks.containers.length - 1];
    for (let i = 0; i < 5; i++) {
      container.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);
  });

  it('re-queries when a settled zoom-out escapes the committed range', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));

    // Zoom in past the deadband: the fast channel carries pixel density,
    // so the settle re-query commits the narrow window as the queried
    // range — the state that used to trap zoom-out (the committed data
    // extent WAS the window, and the wheel clamped to it).
    const container = mocks.containers[mocks.containers.length - 1];
    for (let i = 0; i < 5; i++) {
      container.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    await waitFor(
      () => expect(mocks.fetchSeries).toHaveBeenCalledTimes(2),
      { timeout: 3000 },
    );
    const committed = mocks.fetchSeries.mock.calls[1] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];

    // The commit REBUILDS the plot (fresh uPlot); beat, then zoom back out.
    // The lens ceiling is the FULL-RUN bounds, so the window escapes the
    // committed range — and the settle re-query widens it back.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const latest = mocks.containers[mocks.containers.length - 1];
    for (let i = 0; i < 2; i++) {
      latest.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: 200,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    await waitFor(
      () => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3),
      { timeout: 3000 },
    );
    const widened = mocks.fetchSeries.mock.calls[2] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];
    expect(Date.parse(widened[1].from)).toBeLessThan(
      Date.parse(committed[1].from),
    );
    expect(Date.parse(widened[1].to)).toBeGreaterThan(
      Date.parse(committed[1].to),
    );
  });

  it('a pan past the committed range escapes and re-queries at the settle (CDR item 12)', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));

    // Zoom in first (Ctrl+wheel) so the window has room to pan — the
    // overview is pinned at both edges — and let the settle commit the
    // narrow window as the queried range.
    const container = mocks.containers[mocks.containers.length - 1];
    for (let i = 0; i < 5; i++) {
      container.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          ctrlKey: true,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    await waitFor(
      () => expect(mocks.fetchSeries).toHaveBeenCalledTimes(2),
      { timeout: 3000 },
    );
    const committed = mocks.fetchSeries.mock.calls[1] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];

    // The commit REBUILDS the plot; beat, then PAN the fresh window LATER
    // past the committed range's end. A pan keeps its span, so this is the
    // escape half of the re-query contract riding a pan: the settled window
    // leaves the queried range and the settle re-queries at it.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const latest = mocks.containers[mocks.containers.length - 1];
    for (let i = 0; i < 2; i++) {
      latest.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: 200,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    await waitFor(
      () => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3),
      { timeout: 3000 },
    );
    const panned = mocks.fetchSeries.mock.calls[2] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];
    // The window shifted LATER (wheel-down = later in time): both edges
    // past the committed range's — the escape, not a widening.
    expect(Date.parse(panned[1].from)).toBeGreaterThan(
      Date.parse(committed[1].from),
    );
    expect(Date.parse(panned[1].to)).toBeGreaterThan(
      Date.parse(committed[1].to),
    );
  });

  it('a pan on one row carries the window to the others live (CDR item 12)', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    // Zoom in first so the window has room to pan; the settle re-queries
    // the thrust row and rebuilds its plot, so re-capture the handles
    // afterwards (the ego row survives in place — the broadcast is a scale
    // write, not a rebuild).
    const thrustContainer = currentPlotFor(rowFor('thrust (lbf)')).container!;
    for (let i = 0; i < 5; i++) {
      thrustContainer.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          ctrlKey: true,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(4), {
      timeout: 3000,
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const thrustPlot = currentPlotFor(rowFor('thrust (lbf)'));
    const egoPlot = currentPlotFor(rowFor('ego'));
    const baseline = egoPlot.setScaleCalls;

    // One PLAIN-wheel notch on the thrust row: a pan (no modifier). The
    // interim report rides the event itself — the ego row takes the shifted
    // window before the half-second settle could fire. The waitFor window
    // (400ms) is shorter than the settle's debounce, so resolving on it
    // proves the broadcast was the pan's interim, not a settle.
    thrustPlot.container!.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: 100,
        deltaMode: 0,
        clientX: 450,
        clientY: 100,
        cancelable: true,
        bubbles: true,
      }),
    );
    await waitFor(
      () => expect(egoPlot.setScaleCalls).toBeGreaterThan(baseline),
      { timeout: 400 },
    );
    // Both rows carry the same shifted window, and the pan burnt no query
    // (the query count is unchanged within the window).
    expect(
      Math.abs(egoPlot.scales.x.min - thrustPlot.scales.x.min),
    ).toBeLessThanOrEqual(2);
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(4);
  });
});

describe('the run navigator (CDR item 14)', () => {
  it('a brush drag writes the window to every row live, and the commit rides the shared zoom path', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    const egoPlot = currentPlotFor(rowFor('ego'));
    const brush = () => screen.getByTestId('run-navigator-brush');
    const pointerInit = (clientX: number) => ({
      button: 0,
      pointerId: 1,
      clientX,
      clientY: 10,
      bubbles: true,
      cancelable: true,
    });

    // The navigator's track (the same drive the axis strip uses). The
    // unzoomed brush rests at the queried range — the full run.
    driveStrip();
    await waitFor(() => expect(stripLabels()).not.toBe(''));

    // Zoom In (the shared path — the lens commits synchronously): the
    // window is the middle half of the run. THRUST's ~100ms interval can
    // carry the finer buckets (the deadband trips); EGO's 1 Hz saturates
    // (it holds) — the re-query fans out over the triggering row alone,
    // and the commit narrows the queried range to match.
    await user.click(
      within(plotPane()).getByRole('button', { name: 'Zoom In' }),
    );
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(4));
    // Beat for the landing: the in-place swap and the range commit ride
    // the mock's immediately-resolved promise — the snapshot control
    // re-enables when the busy window closes.
    await waitFor(() => expect(snapshotButton()).toBeEnabled());

    const zoomedCall = mocks.fetchSeries.mock.calls[3] as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ];
    const zoomedFrom = Date.parse(zoomedCall[1].from);
    const labelsBefore = stripLabels();
    const egoScalesBefore = egoPlot.setScaleCalls;

    // Drag the brush body right by 100px: the window pans LATER (the bar
    // moves WITH the pointer). The interim rides the event itself — every
    // row takes the window before any commit (the navigator is no row, so
    // no row is skipped).
    fireEvent.pointerDown(brush(), pointerInit(300));
    fireEvent.pointerMove(window, pointerInit(400));
    expect(egoPlot.setScaleCalls).toBeGreaterThan(egoScalesBefore);
    // The drag itself burns no query — the re-query stays at the commit.
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(4);

    // The release commits through the shared path: the panned window
    // ESCAPES the (narrowed) queried range — the escape re-query fans out
    // over every row at the panned range.
    fireEvent.pointerUp(window, pointerInit(400));
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(6));
    const panned = mocks.fetchSeries.mock.calls.slice(4) as unknown as [
      unknown,
      { from: string; to: string },
      number,
    ][];
    expect(panned).toHaveLength(2);
    expect(panned[0][1].from).toBe(panned[1][1].from);
    expect(panned[0][1].to).toBe(panned[1][1].to);
    expect(Date.parse(panned[0][1].from)).toBeGreaterThan(zoomedFrom);
    // The broadcast landed the panned window on the rows (the commit's
    // visual half — every row, no skip).
    expect(
      Math.abs(egoPlot.scales.x.min - Date.parse(panned[0][1].from)),
    ).toBeLessThanOrEqual(2);
    // The axis strip speaks the committed lens — the brush's catch-up
    // rides the same lens state (item 13's precedent).
    await waitFor(() => expect(stripLabels()).not.toBe(labelsBefore));
  });
});

describe('per-row manual collapse (item 18)', () => {
  it('the fold flag survives focus cycles — collapse a row, focus another, exit focus: the row returns as a strip', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    /** The row's live plot, if it has one (a folded row renders a strip). */
    const hasPlot = (row: HTMLElement) =>
      [...mocks.graphs].some(
        (g) => g.container != null && row.contains(g.container) && !g.destroyed,
      );

    // Fold the thrust row (the header's fold control): it becomes a
    // header strip — the chart is gone, the strip carries the restore
    // control. No query rides the fold (view state on the row).
    await user.click(
      within(rowFor('thrust (lbf)')).getByRole('button', {
        name: 'Collapse this row to a header strip',
      }),
    );
    await within(plotPane()).findByLabelText(
      'Expand thrust (lbf) from the strip',
    );
    expect(hasPlot(rowFor('thrust (lbf)'))).toBe(false);
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(3);

    // Focus the OTHER row: the folded row's strip carries the restore
    // control and NO focus button (focusing a collapsed row means
    // restoring it first — Mark's rule).
    await user.click(
      within(rowFor('ego')).getByRole('button', {
        name: 'Expand this row to full height',
      }),
    );
    await within(plotPane()).findByLabelText('Restore the row stack');
    expect(
      within(plotPane()).queryByLabelText('Expand thrust (lbf) to full height'),
    ).toBeNull();
    expect(
      within(plotPane()).getByLabelText('Expand thrust (lbf) from the strip'),
    ).toBeDefined();

    // Exit focus: the manually collapsed row returns as a STRIP, not full
    // height (rule 1 — the flag is independent of focus).
    await user.click(
      within(plotPane()).getByRole('button', {
        name: 'Restore the row stack',
      }),
    );
    await within(plotPane()).findByLabelText(
      'Expand thrust (lbf) from the strip',
    );
    expect(hasPlot(rowFor('thrust (lbf)'))).toBe(false);
    expect(hasPlot(rowFor('ego'))).toBe(true);
  });
});

describe('per-channel collapse (item 17)', () => {
  it('hides view-side: no re-query, the count reads "N/M", and capture carries the whole row', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));

    // Collapse the row's only channel: VIEW state — the row's query shape
    // is unchanged (the collapsed channel stays in the query), so no
    // re-query fires and expanding will be instant.
    await user.click(
      within(rowFor('thrust (lbf)')).getByRole('button', {
        name: 'Hide thrust (lbf) from the plot',
      }),
    );
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);

    // The header counts the visible channels; the expand-all control
    // appears while any are collapsed.
    await within(plotPane()).findByText('0/1');
    expect(
      within(plotPane()).getByRole('button', { name: 'Expand all channels' }),
    ).toBeDefined();

    // Capture carries the WHOLE row: the snapshot's flat channel list
    // includes the collapsed channel (a snapshot carries the whole row —
    // collapse is view state, and row-config-in-snapshots is the deferred
    // follow-on anyway).
    stubClipboard();
    let mutationVars: { input: { channelIds: string[] } } | undefined;
    mocks.clientMutation.mockImplementation(
      (_doc: { kind?: string }, vars: unknown) => {
        mutationVars = vars as { input: { channelIds: string[] } };
        return {
          toPromise: () =>
            Promise.resolve({
              data: { createPlotSnapshot: { code: 'cap000001' } },
              error: undefined,
            }),
        };
      },
    );
    await user.click(snapshotButton());
    await waitFor(() => expect(mutationVars).toBeDefined());
    expect(mutationVars!.input.channelIds).toEqual(['ch-thrust']);
    // Capture is non-mutating: no re-query rode it.
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);

    // Expanding is instant — the toggle flips back, the count returns to
    // the plain form, and the expand-all control leaves with it.
    await user.click(
      within(plotPane()).getByRole('button', {
        name: 'Show thrust (lbf) in the plot',
      }),
    );
    await within(plotPane()).findByText('1 channel');
    expect(
      within(plotPane()).queryByRole('button', {
        name: 'Expand all channels',
      }),
    ).toBeNull();
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);
  });
});

describe('Explore add-matches-zoom (CDR item 7)', () => {
  it('a row added onto a zoomed stack opens at the settled lens window, and the lens survives the add', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    // ONE saturated row: ego's ~1 Hz data cannot resolve a deeper window,
    // so a deep zoom on it burns no re-query — the settle's visual half
    // activates the lens while the queried range stays the full run. That
    // lens ≠ range state is exactly what the add must respect (the defect:
    // the new row opened at the queried extent while the others kept the
    // settled window).
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));

    driveStrip();
    await waitFor(() => expect(stripLabels()).not.toBe(''));
    const fullRunLabels = stripLabels();

    // Ten notches on the ego row: the window shrinks to ~22% of the span,
    // anchored at the plot center. The settle (half a second) broadcasts the
    // lens — and no row triggers (ego saturates), so the queried range stays.
    const egoPlot = currentPlotFor(rowFor('ego'));
    const container = egoPlot.container!;
    for (let i = 0; i < 10; i++) {
      container.dispatchEvent(
        new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: -100,
          deltaMode: 0,
          clientX: 450,
          clientY: 100,
          cancelable: true,
          bubbles: true,
        }),
      );
    }
    // The settle's lens lands: the strip now speaks the notched window.
    await waitFor(() => expect(stripLabels()).not.toBe(fullRunLabels), {
      timeout: 3000,
    });
    const lensWindow = { ...egoPlot.scales.x };
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1); // no re-query triggered

    // Add thrust onto the zoomed stack: the fan-out re-queries both rows at
    // the union (thrust's bounds sit inside the full run — no widening).
    await addChannelViaTree(user, 'thrust (lbf)');
    await expectPlotted('thrust (lbf)');
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(3));

    // The new row opened at the SETTLED LENS window, not the queried extent.
    const thrustPlot = currentPlotFor(rowFor('thrust (lbf)'));
    expect(thrustPlot.seedWindow).toEqual([lensWindow.min, lensWindow.max]);

    // The existing row kept its window through the landing's in-place swap.
    expect(egoPlot.scales.x).toEqual(lensWindow);

    // …and the lens SURVIVED the add: the strip still speaks the notched
    // window (a cleared lens would drop it back to the full-run labels) —
    // rows, lens, and axis agree after the commit.
    driveStrip();
    expect(stripLabels()).not.toBe(fullRunLabels);
  });
});

describe('Explore zoom actions (CDR item 8)', () => {
  // The toolbar buttons ride the ONE shared lens/settle path (the same
  // broadcast + triggering-set re-query the settle rides) — these pins read
  // the visual half (the synchronous setXWindow broadcast) and the re-query
  // call; the window MATH itself is pinned in src/lib/zoom.test.ts.

  it('Zoom In halves the window about its centre and re-queries through the shared path', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));
    const plot = currentPlotFor(rowFor('thrust (lbf)'));
    const before = { ...plot.scales.x };
    const spanBefore = before.max - before.min;

    await user.click(screen.getByRole('button', { name: 'Zoom In' }));

    // The broadcast landed the halved window on the row synchronously
    // (setXWindow -> setScale), window-centred.
    const after = plot.scales.x;
    expect(after.max - after.min).toBeCloseTo(spanBefore / 2, -1);
    expect((after.min + after.max) / 2).toBeCloseTo(
      (before.min + before.max) / 2,
      -1,
    );
    // The shared path re-queried at the finer window (the deadband triggers
    // — a halved window resolves finer than the committed count).
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(2));
  });

  it('Zoom to Fit snaps the window back to the full-run overview', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));
    const plot = currentPlotFor(rowFor('thrust (lbf)'));
    const full = { ...plot.scales.x };

    // Zoom in first, so there is a zoom to fit away from…
    await user.click(screen.getByRole('button', { name: 'Zoom In' }));
    expect(plot.scales.x.max - plot.scales.x.min).toBeLessThan(
      full.max - full.min,
    );

    // …and Zoom to Fit snaps the window back to the union of the channels'
    // bounds — the full-run overview (the renamed "Reset zoom").
    await user.click(screen.getByRole('button', { name: 'Zoom to Fit' }));
    expect(plot.scales.x.min).toBeCloseTo(full.min, -1);
    expect(plot.scales.x.max).toBeCloseTo(full.max, -1);
  });
});

describe('Explore hotkeys (CDR item 10)', () => {
  // The QuestaSim/Surfer zoom toolbar mapped onto the app's shared zoom
  // actions (item 8's one path): f/F fit, i/I/+ in ×2, o/O/- out ×2, c/C
  // cursor-centred in. The journeys run on the EGO row on purpose: its 1 Hz
  // data saturates at the first query, so the deadband never triggers — no
  // re-query, no commit, and the synchronous scale reads stay clean across
  // a sequence of keypresses (a commit would re-range the window under the
  // journey). The guards are pinned too: the register's at-risk firing
  // scope — not in a text input, no dialog open, bare keys only.

  const setupEgo = async (user: ReturnType<typeof userEvent.setup>) => {
    renderExplore();
    await expandRunA(user);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    resizeTo(900);
    await waitFor(() => expect(mocks.fetchSeries).toHaveBeenCalledTimes(1));
    return currentPlotFor(rowFor('ego'));
  };

  it('i / + zoom in ×2 and o / - zoom out ×2, window-centred', async () => {
    const user = userEvent.setup();
    const plot = await setupEgo(user);
    const before = { ...plot.scales.x };
    const span = before.max - before.min;

    await user.keyboard('i');
    expect(plot.scales.x.max - plot.scales.x.min).toBeCloseTo(span / 2, 0);
    expect((plot.scales.x.min + plot.scales.x.max) / 2).toBeCloseTo(
      (before.min + before.max) / 2,
      0,
    );
    await user.keyboard('+');
    expect(plot.scales.x.max - plot.scales.x.min).toBeCloseTo(span / 4, 0);
    await user.keyboard('o');
    expect(plot.scales.x.max - plot.scales.x.min).toBeCloseTo(span / 2, 0);
    await user.keyboard('-');
    expect(plot.scales.x.max - plot.scales.x.min).toBeCloseTo(span, 0);
    // The saturating row never triggers: the journey burnt no query.
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);
  });

  it('f fits the window back to the full-run overview', async () => {
    const user = userEvent.setup();
    const plot = await setupEgo(user);
    const before = { ...plot.scales.x };

    await user.keyboard('i');
    expect(plot.scales.x.max - plot.scales.x.min).toBeLessThan(
      before.max - before.min,
    );
    await user.keyboard('f');
    expect(plot.scales.x.min).toBeCloseTo(before.min, 0);
    expect(plot.scales.x.max).toBeCloseTo(before.max, 0);
  });

  it('c zooms in ×2 centred on the live cursor time', async () => {
    const user = userEvent.setup();
    const plot = await setupEgo(user);
    const before = { ...plot.scales.x };
    const span = before.max - before.min;

    // Park the pointer at 10% of the plot width and fire the real setCursor
    // hook — the dual-cursor path lands the raw time on pointerTime.
    const target = plot.posToVal(90, 'x');
    plot.cursor.idx = 0;
    plot.cursor.left = 90;
    act(() => {
      plot.opts.hooks!.setCursor![0](plot);
    });

    await user.keyboard('c');
    const after = plot.scales.x;
    expect(after.max - after.min).toBeCloseTo(span / 2, 0);
    // The cursor time HOLDS its 10% fractional position — window-centred
    // would put it at 50%.
    expect((target - after.min) / (after.max - after.min)).toBeCloseTo(
      0.1,
      2,
    );
  });

  it('c with no cursor falls back to window-centred', async () => {
    const user = userEvent.setup();
    const plot = await setupEgo(user);
    const before = { ...plot.scales.x };

    await user.keyboard('c');
    const after = plot.scales.x;
    expect(after.max - after.min).toBeCloseTo(
      (before.max - before.min) / 2,
      0,
    );
    expect((after.min + after.max) / 2).toBeCloseTo(
      (before.min + before.max) / 2,
      0,
    );
  });

  it('a hotkey typed in the tree filter does not fire', async () => {
    const user = userEvent.setup();
    const plot = await setupEgo(user);

    await user.keyboard('i');
    const zoomed = { ...plot.scales.x };
    // The filter is a text input: typing there is typing, not a shortcut.
    await user.click(screen.getByLabelText('Filter runs and channels'));
    await user.keyboard('f');
    expect(plot.scales.x).toEqual(zoomed);
  });

  it('an open dialog blocks the hotkeys', async () => {
    const user = userEvent.setup();
    const plot = await setupEgo(user);

    await user.keyboard('i');
    const zoomed = { ...plot.scales.x };
    // The guard reads the DOM contract (Radix renders this role on every
    // app dialog and popover) — a bare dialog node pins it without
    // orchestrating one.
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.tabIndex = -1;
    document.body.append(dialog);
    try {
      dialog.focus();
      await user.keyboard('f');
      expect(plot.scales.x).toEqual(zoomed);
    } finally {
      dialog.remove();
    }
  });

  it('modifier combinations belong to the browser, not the hotkeys', async () => {
    const user = userEvent.setup();
    const plot = await setupEgo(user);

    await user.keyboard('i');
    const zoomed = { ...plot.scales.x };
    // Ctrl+F finds; it does not fit. (fireEvent carries the modifier
    // explicitly — the keyboard API's combo syntax is its own rabbit hole.)
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
    expect(plot.scales.x).toEqual(zoomed);
  });
});

// --- Back/Forward between codes + the seed window (CR-2-1, CR-2-2) --------------

const SNAP_ALPHA: Snapshot = {
  ...FROZEN,
  code: 'alpha01',
};
const SNAP_BETA: Snapshot = {
  ...FROZEN,
  code: 'beta01',
  channels: [
    {
      id: EGO_ROW.id,
      name: EGO_ROW.name,
      unit: EGO_ROW.unit,
      sourceColumn: EGO_ROW.sourceColumn,
      rowCount: EGO_ROW.rowCount,
      tsMin: EGO_ROW.tsMin,
      tsMax: EGO_ROW.tsMax,
      runId: RUN_A.id,
      runName: RUN_A.name,
    },
  ],
};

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

    // A seeds: its row (thrust + ego — one overlay row, D8).
    await expectPlotted('thrust (lbf)');
    expect(queryPlotted('ego')).not.toBeNull();

    // → B (push): B seeds with its own single-channel definition.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    // B's series landed: A's thrust legend is gone, B's ego remains.
    await waitFor(() => expect(queryPlotted('thrust (lbf)')).toBeNull());
    expect(queryPlotted('ego')).not.toBeNull();

    // Back: A's stored record re-applies — A's legends return (no permanent
    // "loading", no B's channels under A's URL), and NO second lookup
    // happens: the fetch guard keys "currently handling code X", never
    // "ever fetched X".
    await user.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await expectPlotted('thrust (lbf)');
    expect(queryPlotted('ego')).not.toBeNull();

    // Forward again: B's record re-applies the same way.
    await user.click(screen.getByRole('button', { name: 'forward' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(queryPlotted('thrust (lbf)')).toBeNull());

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
    await expectPlotted('thrust (lbf)');

    // → B: its lookup starts and stays pending…
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(pending).toHaveLength(1));

    // …Back to A BEFORE B resolves: A's record re-applies.
    await user.click(screen.getByRole('button', { name: 'back' }));
    await expectPlotted('thrust (lbf)');

    // B's late commit lands now — the generation guard drops it: A's route
    // and state are untouched.
    pending[0]?.({ data: { plotSnapshot: SNAP_BETA }, error: undefined });
    expect(locationText()).toBe('/explore/snapshot/alpha01');
    // A's legends are intact (thrust + ego — B's single-channel state never
    // landed).
    expect(queryPlotted('thrust (lbf)')).not.toBeNull();
    expect(queryPlotted('ego')).not.toBeNull();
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
    await waitFor(() => expect(queryPlotted('thrust (lbf)')).toBeNull());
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
    await expectPlotted('thrust (lbf)');

    // → B (its lookup stays pending), then → bare /explore before it
    // resolves: the bare session keeps the plot the seed left behind.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await user.click(screen.getByRole('button', { name: 'bare' }));
    await waitFor(() => expect(locationText()).toBe('/explore'));

    // B's late commit lands now — the latest-code guard drops it: no
    // single-channel ego query, A's legends untouched.
    resolveBeta?.({ data: { plotSnapshot: SNAP_BETA }, error: undefined });
    // A macrotask boundary: every pending microtask (the .then chain) has
    // run by the assertions below.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(locationText()).toBe('/explore');
    expect(queryPlotted('thrust (lbf)')).not.toBeNull();
    expect(queryPlotted('ego')).not.toBeNull();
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
    // B's single-channel state lands: A's thrust legend is gone.
    await waitFor(() => expect(queryPlotted('thrust (lbf)')).toBeNull());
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

    // The window: capture, reload, and the row's × are all disabled — a
    // plot operation here would be overwritten by the seed that lands.
    const reload = screen.getByRole('button', {
      name: 'Refresh',
    });
    expect(reload).toBeDisabled();
    expect(snapshotButton()).toBeDisabled();
    expect(rowRemoveButton('thrust (lbf)')).toBeDisabled();

    // The tree's add path stays enabled (guard + announce idiom): adding
    // during the window announces instead of racing the seed.
    await addChannelViaTree(user, 'ego');
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Plot is updating'),
    );
    // Only the pre-navigation add queried the series.
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1);

    // Settling the seed (not-found → a normal Explore) closes the window:
    // the busy hint clears with it, and the not-found callout is what the
    // plot region is left showing. The wait retries past the transient busy
    // notice (and the brief frame where both alerts are up) until the busy
    // hint has cleared and the not-found callout is the plot's only alert.
    resolveSeed?.({ data: { plotSnapshot: null }, error: undefined });
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Snapshot not found — exploring live data',
      ),
    );
    expect(reload).toBeEnabled();
    expect(snapshotButton()).toBeEnabled();
    expect(rowRemoveButton('thrust (lbf)')).toBeEnabled();
  });

  it('removing a run with plotted channels during the window announces instead of confirming', async () => {
    // G-1's busy branch: the removal IS a plot operation (Amendment 2) —
    // inside the seed window it takes the guard + announce idiom like the
    // tree's add path, because the channel list the confirm would show
    // could be overwritten by the seed landing underneath it.
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // Keep the seed lookup pending: the busy window is open.
    const impl = mocks.clientQuery.getMockImplementation()!;
    mocks.clientQuery.mockImplementation(
      (doc: { kind?: string }, vars: { runId?: string; code?: string }) => {
        if (doc?.kind === 'snapshot' && vars.code === 'alpha01') {
          return { toPromise: () => new Promise(() => {}) };
        }
        return impl(doc, vars);
      },
    );
    await user.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );

    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Plot is updating'),
    );
    // No confirm dialog — and the run is still in scope.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByRole('treeitem', { name: RUN_A.name }),
    ).toBeInTheDocument();
  });
});

// A snapshot over twenty frozen channels — exactly at the row cap. The seed
// lands it as ONE row: the TW-G1 capped-drop target and the TW-G2 "enabled at
// exactly 20" boundary.
const capChannels = Array.from({ length: 20 }, (_, i) => ({
  id: `ch-cap-${i}`,
  name: `cap${i}`,
  unit: null,
  sourceColumn: `cap${i}`,
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:09:59Z',
  runId: RUN_A.id,
  runName: RUN_A.name,
}));
const SNAP_CAP20: Snapshot = {
  ...FROZEN,
  code: 'cap20',
  channels: capChannels,
};

//
// TW-G1: the plot-notice surface.
//
// The cap rejection, the failed-add reason, and the busy guard are
// announce-only without the plot-notice surface (the sr-only status region):
// a sighted user sees nothing happen. The surface carries those messages
// visibly on the seedError pattern, while the sr-only announcements stay
// (visible AND announced). These pins drive the real triggers — a capped
// drop, a blocked add, a failing query — and the seedError lifecycle (the
// next query start or removal clears it).

describe('Explore plot-notice surface (TW-G1)', () => {
  /** Stub an element's geometry: the drop hit-test reads getBoundingClientRect
   *  (jsdom reports zeros, so a drop could never land ON a row). */
  const stubRect = (el: Element) => {
    el.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 600,
        left: 0,
        right: 800,
        width: 800,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  };

  it('a capped drop shows a VISIBLE reason naming the cap — and the row stays untouched', async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = { cap20: { snapshot: SNAP_CAP20 } };
    renderExplore('/explore/snapshot/cap20');
    // The seed lands: one row over the twenty captured channels — at the cap.
    await expectPlotted('cap0');
    const seriesCallsAfterSeed = mocks.fetchSeries.mock.calls.length;

    // Bring the tree's channels up so there is a twenty-first to drop.
    await user.click(
      await screen.findByRole('button', { name: `Expand ${RUN_A.name}` }),
    );
    const thrustTreeRow = await screen.findByRole('treeitem', {
      name: 'thrust (lbf)',
    });

    // Stub the pane AND the row so hitRow can land the drop ON the row.
    stubRect(plotPane());
    const row = plotPane().querySelector('[data-row-id]');
    if (!row) throw new Error('no seeded row to drop onto');
    stubRect(row);

    // Drag thrust onto the full row: the cap rejects it.
    fireEvent.pointerDown(thrustTreeRow, {
      button: 0,
      pointerId: 1,
      bubbles: true,
      cancelable: true,
      clientX: 50,
      clientY: 50,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 400, clientY: 300 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 400, clientY: 300 });

    // The rejection is VISIBLE (the notice surface) AND announced — and it
    // names the cap (REQ-ts.row-merge). The drop left the row untouched: no
    // new query, and thrust is not plotted.
    await waitFor(() =>
      expect(within(plotPane()).getByRole('alert')).toHaveTextContent(
        'A row holds at most 20 channels',
      ),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('A row holds at most 20 channels'),
    );
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(seriesCallsAfterSeed);
    expect(queryPlotted('thrust (lbf)')).toBeNull();

    // A removal clears the notice — the seedError lifecycle.
    await removeRowFor(user, 'cap0');
    expect(within(plotPane()).queryByRole('alert')).toBeNull();
  });

  it('the busy guard shows the reason visibly alongside the announcement', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // Keep the seed lookup pending: the busy window is open.
    const impl = mocks.clientQuery.getMockImplementation()!;
    mocks.clientQuery.mockImplementation(
      (doc: { kind?: string }, vars: { runId?: string; code?: string }) => {
        if (doc?.kind === 'snapshot' && vars.code === 'alpha01') {
          return { toPromise: () => new Promise(() => {}) };
        }
        return impl(doc, vars);
      },
    );
    await user.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );

    // An add during the window: the busy reason is VISIBLE (the notice) AND
    // announced — the guard idiom, now on both channels.
    await addChannelViaTree(user, 'ego');
    await waitFor(() =>
      expect(within(plotPane()).getByRole('alert')).toHaveTextContent(
        'Plot is updating — try again shortly',
      ),
    );
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Plot is updating — try again shortly'),
    );
  });

  it('a failed add shows the server reason visibly — and the next query start clears it', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);

    // Every series query fails: the add commits no row (R-4), so the notice
    // surface is the only visible reason (E2E-OBS-2).
    mocks.fetchSeries.mockRejectedValue(new Error('boom'));
    await addChannelViaTree(user, 'thrust (lbf)');
    await waitFor(() =>
      expect(within(plotPane()).getByRole('alert')).toHaveTextContent('boom'),
    );
    await waitFor(() => expect(statusRegion()).toHaveTextContent('boom'));
    expect(queryPlotted('thrust (lbf)')).toBeNull();
    expect(screen.getByText(/Drag a channel here/)).toBeInTheDocument();

    // The retry's query start clears the notice; the add then lands.
    mocks.fetchSeries.mockImplementation(async (channels: PlotChannel[]) =>
      seriesFor(channels),
    );
    await addChannelViaTree(user, 'thrust (lbf)');
    await expectPlotted('thrust (lbf)');
    await waitFor(() =>
      expect(within(plotPane()).queryByRole('alert')).toBeNull(),
    );
  });
});

//
// TW-G2: the Snapshot cap guard.
//
// A capture carries the WHOLE flat plotted set, but the server rejects a
// snapshot over the 20-channel cap (the series query's cap — the row cap
// mirrors it). Rows are capped individually and unbounded in count, so the
// flat set can pass the cap; the Snapshot control guards it instead of
// letting the capture fail at query time — disabled with the reason named,
// enabled at exactly 20, re-enabled when the set shrinks. No 21+ channel
// fixture exists for e2e (the cap rejection is unit-only by precedent), so
// this unit pin is the gate.

describe('Explore snapshot cap guard (TW-G2)', () => {
  it('disables past the cap with the reason named, enables at 20, and re-enables on shrink', async () => {
    const user = userEvent.setup();
    mocks.snapshotByCode = { cap20: { snapshot: SNAP_CAP20 } };
    renderExplore('/explore/snapshot/cap20');
    // The seed lands twenty channels — exactly at the cap: Snapshot ENABLED
    // (the boundary), carrying no guard reason.
    await expectPlotted('cap0');
    await waitFor(() => expect(snapshotButton()).toBeEnabled());
    expect(snapshotButton()).not.toHaveAttribute('title');

    // A twenty-first channel (the tree's thrust) pushes the flat set past the
    // cap: Snapshot DISABLED with the reason named.
    await user.click(
      await screen.findByRole('button', { name: `Expand ${RUN_A.name}` }),
    );
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    await addChannelViaTree(user, 'thrust (lbf)');
    await expectPlotted('thrust (lbf)');
    await waitFor(() => expect(snapshotButton()).toBeDisabled());
    expect(snapshotButton()).toHaveAttribute(
      'title',
      'A snapshot holds at most 20 channels',
    );

    // Removing the twenty-first channel shrinks the set back to twenty:
    // Snapshot RE-ENABLES (the guard tracks the live flat set).
    await removeRowFor(user, 'thrust (lbf)');
    await waitFor(() => expect(snapshotButton()).toBeEnabled());
    expect(snapshotButton()).not.toHaveAttribute('title');
  });
});

// --- ?run= entry hint (D6) + reloadAtRange rollback ------------------------------

describe('Explore run scope removal (CR-4-1 + Mark confirm ask)', () => {
  it('a run with NO plotted channels removes straight away — no dialog', async () => {
    const user = userEvent.setup();
    renderExplore('/explore?run=run-a');
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    // Nothing plotted: the × removes the row with nothing to lose — no
    // confirm, because the plot would lose nothing (Mark, 2026-12-08).
    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    expect(screen.queryByRole('treeitem', { name: RUN_A.name })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a run WITH plotted channels confirms first — and confirming drops both', async () => {
    const user = userEvent.setup();
    renderExplore('/explore?run=run-a');
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    await addChannelViaTree(user, 'thrust (lbf)');
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');

    // The × on a run whose channels are plotted opens the confirm — the
    // list IS the disclosure: exactly what the plot loses, named, before
    // anything is dropped.
    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName(
      `Remove ${RUN_A.name} from explore?`,
    );
    expect(within(dialog).getByText('thrust (lbf)')).toBeTruthy();
    expect(within(dialog).getByText('ego')).toBeTruthy();

    // Cancel leaves everything untouched…
    await user.click(
      within(dialog).getByRole('button', { name: 'Cancel' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByRole('treeitem', { name: RUN_A.name }),
    ).toBeTruthy();
    expect(queryPlotted('thrust (lbf)')).toBeTruthy();

    // …confirming drops the run AND its plotted channels (the old
    // "channels stay plotted" split is gone — a run leaving the tree with
    // its series still on the graph was the inconsistency Mark flagged).
    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Remove run and channels' }),
    );
    expect(screen.queryByRole('treeitem', { name: RUN_A.name })).toBeNull();
    expect(queryPlotted('thrust (lbf)')).toBeNull();
    expect(queryPlotted('ego')).toBeNull();
    // Both channels gone → the plot returns to its idle state.
    expect(screen.getByText(/Drag a channel here/)).toBeInTheDocument();
  });

  it('the removed run stays removed across later renders — the scope union is no longer reactive', async () => {
    // CR-4-1's resurrection bug needed the removed run's channels to STAY
    // plotted for the reactive scope effect to re-scope from. The confirm
    // flow drops them with the run, so the vector is gone by construction —
    // this pins the outcome: after a confirmed removal the row is gone and
    // nothing brings it back on its own.
    const user = userEvent.setup();
    renderExplore('/explore?run=run-a');
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    await addThrust(user);
    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Remove run and channels' }),
    );
    expect(screen.queryByRole('treeitem', { name: RUN_A.name })).toBeNull();
    // Re-adding is the explicit entry point again (the dialog), and the
    // row comes back — removal is scope state, not a cache wipe.
    await user.click(
      screen.getByRole('button', { name: 'Add run to explore' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: /add runs/i,
    });
    await user.click(
      within(dialog).getByRole('checkbox', { name: RUN_A.name }),
    );
    await user.click(
      within(dialog).getByRole('button', { name: /^add/i }),
    );
    await screen.findByRole('treeitem', { name: RUN_A.name });
  });

  it('the snapshot seed still scopes to its captured run', async () => {
    // The seed is one of the explicit scope entry points (CR-4-1 moved the
    // union from a reactive effect into the seed paths): the captured run's
    // row lands in the tree with no dialog interaction at all.
    mocks.snapshot = FROZEN;
    renderExplore('/explore/snapshot/frozen01');
    await screen.findByRole('treeitem', { name: RUN_A.name });
    expect(screen.queryByRole('treeitem', { name: RUN_B.name })).toBeNull();
    await expectPlotted('thrust (lbf)');
  });

  it('removing a run clears its channel selection — the inspector stops offering the orphaned channel (CR-5-1)', async () => {
    const user = userEvent.setup();
    renderExplore('/explore?run=run-a');
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    // Select the thrust row (the row click): the inspector now offers the
    // channel.
    await user.click(screen.getByRole('treeitem', { name: /thrust \(lbf\)/ }));
    await screen.findByRole('button', { name: 'Add to plot' });
    // Remove the run (nothing plotted → the straight-away path).
    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    expect(screen.queryByRole('treeitem', { name: RUN_A.name })).toBeNull();
    // The selection left with the run: no orphaned "Add to plot" remains
    // for a channel whose run is gone — clicking it would re-plot a
    // channel of an out-of-scope run, the exact split Amendment 2
    // eliminates (CR-5-1).
    expect(
      screen.queryByRole('button', { name: 'Add to plot' }),
    ).toBeNull();
  });

  it('an instant removal lands focus on the tree filter, not <body> (CR-5-2)', async () => {
    const user = userEvent.setup();
    renderExplore('/explore?run=run-a');
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    // A second run in scope, so removing the first leaves the tree (and
    // its filter input — the focus target) mounted.
    await user.click(
      screen.getByRole('button', { name: 'Add run to explore' }),
    );
    const dialog = await screen.findByRole('dialog', { name: /add runs/i });
    await user.click(within(dialog).getByRole('checkbox', { name: RUN_B.name }));
    await user.click(within(dialog).getByRole('button', { name: /^add/i }));
    await screen.findByRole('treeitem', { name: RUN_B.name });
    // Remove run A (nothing plotted → straight-away path). The × button
    // unmounts with the row; focus must land on the pane's stable control.
    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    expect(screen.queryByRole('treeitem', { name: RUN_A.name })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByLabelText('Filter runs and channels'),
    );
  });

  it('confirming a removal lands focus on the tree filter, not <body> (CR-5-2)', async () => {
    const user = userEvent.setup();
    renderExplore('/explore?run=run-a');
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    await user.click(
      screen.getByRole('button', { name: 'Add run to explore' }),
    );
    const dialog = await screen.findByRole('dialog', { name: /add runs/i });
    await user.click(within(dialog).getByRole('checkbox', { name: RUN_B.name }));
    await user.click(within(dialog).getByRole('button', { name: /^add/i }));
    await screen.findByRole('treeitem', { name: RUN_B.name });
    // Plot run A's thrust, then remove it: the confirm path's trigger also
    // unmounts — the dialog's finalFocus must land focus on the
    // filter input (the default restore would otherwise drop it on <body>).
    await addThrust(user);
    await user.click(
      screen.getByRole('button', {
        name: `Remove ${RUN_A.name} from explore`,
      }),
    );
    const confirm = await screen.findByRole('dialog', {
      name: new RegExp(`remove ${RUN_A.name} from explore`, 'i'),
    });
    await user.click(
      within(confirm).getByRole('button', { name: 'Remove run and channels' }),
    );
    expect(screen.queryByRole('treeitem', { name: RUN_A.name })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByLabelText('Filter runs and channels'),
    );
  });
});

describe('Explore ?run= entry hint', () => {
  it('auto-expands the matching run through the lazy path and plots nothing', async () => {
    renderExplore('/explore?run=run-a');
    // The hinted run's channels lazy-load via the expand path: first the
    // streams skeleton, then the implicit stream's channels…
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    expect(mocks.clientQuery).toHaveBeenCalledWith(
      { kind: 'streams' },
      { runId: 'run-a' },
    );
    expect(mocks.clientQuery).toHaveBeenCalledWith(
      { kind: 'channels' },
      { runId: 'run-a', streamId: IMPLICIT_A.id },
    );
    // …exactly once (expand-once: the ref guard survives StrictMode's
    // double-mount and a re-expand never re-fetches).
    const channelCalls = mocks.clientQuery.mock.calls.filter(
      ([doc]) => (doc as { kind?: string })?.kind === 'channels',
    );
    expect(channelCalls).toHaveLength(1);
    // …and nothing is auto-plotted (plotting stays the deliberate action).
    expect(mocks.fetchSeries).not.toHaveBeenCalled();
    expect(screen.getByText(/Drag a channel here/)).toBeInTheDocument();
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
    await expectPlotted('thrust (lbf)');
    // …but the hint never triggers a separate lazy-fetch for run-a.
    expect(
      mocks.clientQuery.mock.calls.filter(
        ([doc]) => (doc as { kind?: string })?.kind === 'channels',
      ),
    ).toHaveLength(0);
  });
});

describe('Explore reloadAtRange rollback', () => {
  it('keeps the committed range when a zoom re-query fails (no stale-range drift)', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // The committed range is the channel's full span — the query's own args
    // are the evidence (the caption that used to display it is gone).
    const lastRange = () => {
      const calls = mocks.fetchSeries.mock.calls;
      return calls[calls.length - 1]?.[1];
    };
    expect(lastRange()).toStrictEqual({
      from: '2026-12-01T00:00:00.000000Z',
      to: '2026-12-01T00:09:59.000000Z',
    });

    // Zoom/pan OUT beyond the data, then fail the re-query. (A window
    // WIDER than the committed one, so the rollback is observable below —
    // an inward zoom would be swallowed by the channels' own bounds.)
    mocks.graphs[mocks.graphs.length - 1].scales.x = {
      min: Date.parse('2026-11-30T23:00:00Z'),
      max: Date.parse('2026-12-01T01:00:00Z'),
    };
    mocks.fetchSeries.mockRejectedValue(new Error('boom'));
    await user.click(
      screen.getByRole('button', { name: 'Refresh' }),
    );

    // The failure surfaces…
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');

    // …but the range commit rolled back. The observable: a LATER op that
    // unions the committed range with new channels' bounds (addChannels →
    // plotRange). Had the failed query advanced queriedRange to the wide
    // window, the add would query the wide window; with the rollback it
    // queries the full span. (Capture is no observable here — its button
    // is disabled while a row sits in 'error'.)
    mocks.fetchSeries.mockImplementation(async (channels: PlotChannel[]) =>
      seriesFor(channels),
    );
    // The add fans out over BOTH rows — the new ego row and the thrust row
    // the failed reload left in 'error' — four queries in all.
    await addChannelViaTree(user, 'ego');
    await waitFor(() =>
      expect(mocks.fetchSeries).toHaveBeenCalledTimes(4),
    );
    expect(lastRange()).toStrictEqual({
      from: '2026-12-01T00:00:00.000000Z',
      to: '2026-12-01T00:09:59.000000Z',
    });
  });
});

describe('Explore removal is client-side (no re-query)', () => {
  it('filters the row stack AND the traces in the same commit — zero queries, instant', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    const callsBefore = mocks.fetchSeries.mock.calls.length;

    await removeRowFor(user, 'thrust (lbf)');

    // No re-query: the survivors' buckets at the queried range are exactly
    // what the server already returned — removal cannot change them. (The
    // old path re-queried and the removed line lingered until it landed.)
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(callsBefore);
    // The row and its traces filter in the SAME synchronous commit…
    expect(queryPlotted('thrust (lbf)')).toBeNull();
    expect(queryPlotted('ego')).not.toBeNull();
    // …and the removal is announced on every path (the live region is the
    // only trace for assistive tech). announce() clears-then-sets after a
    // 60ms beat, so this needs the file's waitFor idiom.
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Removed thrust from plot'),
    );
  });

  it("the last row's removal empties the plot without a query", async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);
    const callsBefore = mocks.fetchSeries.mock.calls.length;

    await removeRowFor(user, 'thrust (lbf)');

    expect(mocks.fetchSeries).toHaveBeenCalledTimes(callsBefore);
    expect(screen.getByText(/Drag a channel here/)).toBeVisible();
    await waitFor(() =>
      expect(statusRegion()).toHaveTextContent('Removed thrust from plot'),
    );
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
    // alpha01's lookup commits — its series query starts and stays pending
    // — while the seeded row is committed optimistically: the row's status
    // is 'loading', and no series has landed yet. (The strip used to be
    // the visible commit signal; round 6 removed it — the in-flight query
    // is the synchronization point now: fetchSeries having been called
    // means the lookup's .then ran every state commit before the row
    // load.)
    await waitFor(() => expect(resolveAlpha).toBeDefined());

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
    // names the detour. (Pre-fix: the dropped commit left the plot
    // stranded at 'loading' over the abandoned seed's channels — frozen
    // spinner, no placeholder, Reload/Snapshot disabled, surviving
    // navigation to bare /explore.)
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByText(/Drag a channel here/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Snapshot not found — exploring live data',
    );
    expect(queryPlotted('thrust (lbf)')).toBeNull();

    // The busy guard no longer swallows a re-add: the abandoned seed's
    // rows were rolled back, so adding thrust queries again (2 calls: the
    // dropped seed + this add) and the row lands.
    mocks.fetchSeries.mockImplementation(async (channels: PlotChannel[]) =>
      seriesFor(channels),
    );
    await user.click(
      screen.getByRole('button', { name: `Expand ${RUN_A.name}` }),
    );
    await screen.findByRole('treeitem', { name: 'thrust (lbf)' });
    await addChannelViaTree(user, 'thrust (lbf)');
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(2);
    await expectPlotted('thrust (lbf)');

    // The abandoned code's record is intact: Back re-applies alpha01 —
    // no second lookup, its legends return. The settle rolled back the
    // shared plot state, not the per-code outcome records.
    await user.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await expectPlotted('ego');
    expect(queryPlotted('thrust (lbf)')).not.toBeNull();
    expect(snapshotCallsFor('alpha01')).toHaveLength(1);
  });
});

describe('Explore seed-failure rollback unification (CR-3-5)', () => {
  it('series failure on a first seed rolls back to EMPTY, not the prior state', async () => {
    const user = userEvent.setup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user);

    // The prior session's plot: thrust, settled (its row 'ok').
    mocks.snapshotByCode = { alpha01: { snapshot: SNAP_ALPHA } };
    mocks.fetchSeries.mockRejectedValue(new Error('boom'));
    await user.click(screen.getByRole('button', { name: 'alpha' }));

    // The loud callout names the problem…
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
    // …but the rollback lands on EMPTY, not the prior state: a failed seed
    // must never strand another session's — or another code's — plot state
    // under this URL. The workspace is a clean, fully usable Explore
    // (same semantics as the re-apply path's rollback).
    expect(screen.getByText(/Drag a channel here/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Refresh' }),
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
    await addChannelViaTree(user, 'thrust (lbf)');
    await waitFor(() => expect(pending.has(1)).toBe(true));

    // …and the user navigates to alpha01 before it resolves. The seed
    // commits first (2-channel query, resolved here):
    await user.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/alpha01'),
    );
    await waitFor(() => expect(pending.has(2)).toBe(true));
    pending.get(2)?.(seriesFor(SNAP_ALPHA.channels.map((c) => ({ ...c }))));
    await expectPlotted('ego');
    await expectPlotted('thrust (lbf)');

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

    // alpha01's seeded state is untouched: both legends remain, the URL is
    // alpha01's, and the add's announcement never fires under the wrong
    // URL. Pre-fix the bare session's plot committed over the seeded
    // state ("Added … to plot" announced over the wrong channels; the ego
    // row vanished).
    expect(locationText()).toBe('/explore/snapshot/alpha01');
    expect(queryPlotted('ego')).not.toBeNull();
    expect(queryPlotted('thrust (lbf)')).not.toBeNull();
    const politeRegion = () =>
      screen
        .getAllByRole('status')
        .find((el) => el.getAttribute('aria-live') === 'polite') as HTMLElement;
    expect(politeRegion()).not.toHaveTextContent('Added thrust to plot');
  });
});

describe('Explore bare-entry stranded settle (CR-5-1)', () => {
  // The reviewer's double-navigation interleave: a plot query in flight on
  // bare /explore → navigate to an unvisited code (the generation bumps) →
  // the query resolves and is stale-dropped WITHOUT touching the status →
  // navigate back to bare BEFORE the code's lookup resolves (the bare
  // branch resets the code ref; CR-3-2's no-bump decision keeps the
  // generation) → the lookup resolves and is dropped by the ref guard.
  // Nothing in flight can ever release the status: bare /explore strands in
  // 'loading' — frozen spinner, Reload/Snapshot/chip-remove disabled, adds
  // announce "Plot is updating" forever. The bare branch's entry settle
  // releases it.

  /** Hold beta01's snapshot lookup pending until the test releases it. */
  function holdBetaLookup(): {
    isPending: () => boolean;
    resolve: () => void;
  } {
    const impl = mocks.clientQuery.getMockImplementation()!;
    let resolveBeta: ((value: unknown) => void) | undefined;
    let pending = false;
    mocks.clientQuery.mockImplementation(
      (doc: { kind?: string }, vars: { runId?: string; code?: string }) => {
        if (doc?.kind === 'snapshot' && vars.code === 'beta01') {
          pending = true;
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
    return {
      isPending: () => pending,
      resolve: () =>
        resolveBeta?.({ data: { plotSnapshot: SNAP_BETA }, error: undefined }),
    };
  }

  const politeRegion = () =>
    screen
      .getAllByRole('status')
      .find((el) => el.getAttribute('aria-live') === 'polite') as HTMLElement;

  it('a double navigation around an in-flight op settles the status at bare entry — the settled prior plot survives, controls re-enable', async () => {
    const user = userEvent.setup();
    // The op's query (the add of ego — the fan-out's ego row) stays
    // pending; the other queries (thrust's add, and the thrust row's
    // re-query the ego add fans out with) resolve normally.
    let resolveOp: ((v: SeriesResult[]) => void) | undefined;
    mocks.fetchSeries.mockImplementation((channels: PlotChannel[]) => {
      if (channels[0]?.id === 'ch-ego') {
        return new Promise<SeriesResult[]>((resolve) => {
          resolveOp = resolve;
        });
      }
      return Promise.resolve(seriesFor(channels));
    });
    const beta = holdBetaLookup();
    renderExplore();
    await expandRunA(user);
    await addThrust(user); // settles: the thrust row, status 'ok'

    // The op in flight on bare: adding ego. Status 'loading' — the busy
    // window holds (sanity: Snapshot is disabled mid-query)…
    await addChannelViaTree(user, 'ego');
    await waitFor(() => expect(resolveOp).toBeDefined());
    expect(snapshotButton()).toBeDisabled();

    // …→ the unvisited code (its lookup stays pending — the sync point:
    // the held lookup means the code branch ran and claimed the
    // generation) — the claim supersedes the op's token.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(beta.isPending()).toBe(true));

    // The op resolves LATE — stale (CR-3-2's drop): silently, status
    // untouched.
    resolveOp?.(
      seriesFor([THRUST, { ...EGO_ROW, runId: RUN_A.id, runName: RUN_A.name }]),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    // → bare BEFORE the code's lookup resolves.
    await user.click(screen.getByRole('button', { name: 'bare' }));
    await waitFor(() => expect(locationText()).toBe('/explore'));

    // The code's late lookup resolves — dropped by the ref guard, status
    // untouched. After the bare-entry settle, this drop must be
    // status-neutral (it is: every drop path returns before mutating).
    beta.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // THE FIX: the stranded 'loading' is released to the value the
    // surviving plot state shows. Pre-fix this is the defect: the overlay
    // spinner (a second role="status") sits over the frozen chart, and
    // Snapshot/Reload stay disabled forever.
    expect(locationText()).toBe('/explore');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    // The settled prior plot survived the detour: the dropped add committed
    // nothing (adds commit on success only).
    expect(queryPlotted('thrust (lbf)')).not.toBeNull();
    expect(queryPlotted('ego')).toBeNull();
    // The busy window released: capture and reload are available again.
    expect(snapshotButton()).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Refresh' }),
    ).toBeEnabled();

    // And the busy guard no longer swallows a new op: the re-add queries
    // again (no "Plot is updating") and the row lands.
    mocks.fetchSeries.mockImplementation(async (channels: PlotChannel[]) =>
      seriesFor(channels),
    );
    await addChannelViaTree(user, 'ego');
    await expectPlotted('ego');
    expect(politeRegion()).not.toHaveTextContent('Plot is updating');
  });

  it('a double navigation around a FIRST add settles the empty bare session to idle — the re-add queries again', async () => {
    const user = userEvent.setup();
    // The first add's query (the only one) stays pending.
    let resolveAdd: ((v: SeriesResult[]) => void) | undefined;
    mocks.fetchSeries.mockImplementation(
      () =>
        new Promise<SeriesResult[]>((resolve) => {
          resolveAdd = resolve;
        }),
    );
    const beta = holdBetaLookup();
    renderExplore();
    await expandRunA(user);

    // The FIRST add on bare is in flight — nothing plotted yet, status
    // 'loading'…
    await addChannelViaTree(user, 'thrust (lbf)');
    await waitFor(() => expect(resolveAdd).toBeDefined());

    // …→ the code (lookup pending — the sync point that the code branch
    // ran) → the add resolves stale-dropped → bare before the lookup
    // resolves → the lookup drops too.
    await user.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() =>
      expect(locationText()).toBe('/explore/snapshot/beta01'),
    );
    await waitFor(() => expect(beta.isPending()).toBe(true));
    resolveAdd?.(seriesFor([THRUST]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await user.click(screen.getByRole('button', { name: 'bare' }));
    await waitFor(() => expect(locationText()).toBe('/explore'));
    beta.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // THE FIX: the empty bare session settles to 'idle' — the placeholder
    // is the settled empty state, and the re-add is no longer swallowed by
    // the busy guard. Pre-fix the re-add announced "Plot is updating" and
    // fired no query (the status-strand assert below fails red).
    expect(screen.getByText(/Drag a channel here/)).toBeInTheDocument();
    mocks.fetchSeries.mockImplementation(async (channels: PlotChannel[]) =>
      seriesFor(channels),
    );
    await addChannelViaTree(user, 'thrust (lbf)');
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(2);
    await expectPlotted('thrust (lbf)');
    expect(politeRegion()).not.toHaveTextContent('Plot is updating');
  });

  it('an in-flight bare op is NOT settled away mid-query — the busy window holds and the op settles itself (no clobber)', async () => {
    const user = userEvent.setup();
    let resolveAdd: ((v: SeriesResult[]) => void) | undefined;
    mocks.fetchSeries.mockImplementation(
      () =>
        new Promise<SeriesResult[]>((resolve) => {
          resolveAdd = resolve;
        }),
    );
    renderExplore();
    await expandRunA(user);

    // The add is in flight on bare — NO navigation: the op's generation
    // token is CURRENT, so it will still settle itself. The effect re-ran
    // on the status change (the bare branch), but the bare-entry settle
    // must not touch a live loader's status (that would release the busy
    // window mid-query and clobber the one-op-at-a-time rule).
    await addChannelViaTree(user, 'thrust (lbf)');
    await waitFor(() => expect(resolveAdd).toBeDefined());

    expect(snapshotButton()).toBeDisabled(); // the busy window holds…
    await addChannelViaTree(user, 'ego');
    await waitFor(() =>
      expect(politeRegion()).toHaveTextContent('Plot is updating'),
    );
    expect(mocks.fetchSeries).toHaveBeenCalledTimes(1); // …and swallows the second op

    // The op settles itself: the row lands, the busy window releases.
    resolveAdd?.(seriesFor([THRUST]));
    await expectPlotted('thrust (lbf)');
    expect(snapshotButton()).toBeEnabled();
  });
});
