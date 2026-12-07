import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from 'urql';
import { useParams, useSearchParams } from 'react-router';
import {
  ArrowClockwiseIcon,
  CameraIcon,
  MagnifyingGlassMinusIcon,
  WarningOctagonIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  runsQuery,
  runChannelsQuery,
  createPlotSnapshotDocument,
  plotSnapshotQuery,
} from '@/api/operations';
import { client } from '@/api/client';
import {
  DEFAULT_BUCKETS,
  fetchSeries,
  formatUtcRange,
  plotRange,
  seriesLabels,
  toPlotChannels,
  toRFC3339,
  type PlotChannel,
  type Range,
  type SeriesResult,
  type Snapshot,
} from '@/api/timeseries';
import Nav from '@/components/Nav';
import {
  ChannelTree,
  type ChannelLoadState,
  type RunNodeData,
  type TreeSelection,
} from '@/components/ChannelTree';
import { CapturePopover } from '@/components/CapturePopover';
import { ExploreInspector, InspectorRail } from '@/components/ExploreInspector';
import { Splitter } from '@/components/Splitter';
import { usePersistedWidth } from '@/lib/usePersistedWidth';
import TimeseriesPlot, {
  type TimeseriesPlotHandle,
} from '@/components/TimeseriesPlot';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

type SeriesStatus = 'idle' | 'loading' | 'ok' | 'error';

/** The per-code result of the snapshot lookup (plot-link seeding). */
type SnapshotOutcome =
  | { kind: 'loading' }
  | { kind: 'found'; snapshot: Snapshot }
  /** Unknown or malformed code — the session continues as a normal Explore. */
  | { kind: 'not-found' }
  | { kind: 'error'; message: string };

/**
 * The frozen zoom window (epoch ms) of a snapshot definition, or null when
 * the capture was unzoomed — the seeded session then opens on the plain
 * queried range. Half-specified or inverted windows degrade to null rather
 * than fighting a broken viewport (capture validation rejects those at the
 * source; this is defense for hand-crafted rows).
 */
function snapshotZoomWindow(snap: Snapshot): [number, number] | null {
  if (!snap.zoomFrom || !snap.zoomTo) return null;
  const from = Date.parse(snap.zoomFrom);
  const to = Date.parse(snap.zoomTo);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
  return [from, to];
}

/**
 * Explore (`/explore`): channel tree · plot · inspector (the approved
 * mockups). Plotting is an explicit action — drag the grip, the node's `+`,
 * the inspector button, or Enter/Space on a focused channel; selecting a
 * node only drives the inspector (the accident guard, US-ts.plot).
 */
function Explore() {
  const [runsState] = useQuery({ query: runsQuery });
  const runs = useMemo<RunNodeData[]>(
    () => (runsState.data?.runs ?? []).map((r) => ({ id: r.id, name: r.name })),
    [runsState.data],
  );

  // --- Tree state ------------------------------------------------------------
  const [filter, setFilter] = useState('');
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});
  const [channelsByRun, setChannelsByRun] = useState<
    Record<string, ChannelLoadState>
  >({});
  const [selection, setSelection] = useState<TreeSelection | null>(null);

  // Lazy channel fetch on first expand (the load state lives here, keyed by
  // run; the ref guards against duplicate fetches across re-expands).
  const channelFetchRef = useRef<Set<string>>(new Set());

  const toggleExpand = useCallback((runId: string) => {
    setExpandedRuns((prev) => ({ ...prev, [runId]: !prev[runId] }));
    if (channelFetchRef.current.has(runId)) return;
    channelFetchRef.current.add(runId);
    setChannelsByRun((prev) => ({ ...prev, [runId]: { loading: true } }));
    void client
      .query(runChannelsQuery, { runId })
      .toPromise()
      .then((result) => {
        setChannelsByRun((prev) => ({
          ...prev,
          [runId]: result.error
            ? { loading: false, error: result.error.message }
            : { loading: false, channels: result.data?.runChannels ?? [] },
        }));
      });
  }, []);

  // --- Plot state ------------------------------------------------------------
  const [plotChannels, setPlotChannels] = useState<PlotChannel[]>([]);
  const [queriedRange, setQueriedRange] = useState<Range | null>(null);
  // The bucket count the current series was queried at (caption + capture
  // freeze this triple; the UI always queries the series default today, but
  // a snapshot seeded from a captured definition replays its own buckets).
  const [queriedBuckets, setQueriedBuckets] = useState(DEFAULT_BUCKETS);
  const [series, setSeries] = useState<SeriesResult[] | null>(null);
  const [seriesStatus, setSeriesStatus] = useState<SeriesStatus>('idle');
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  // The capture confirmation popover (round 6 — replaces the provenance
  // strip): set on every successful capture (re-shows/re-anchors on
  // repeats), dismissed by click-away/Escape. `copied` records whether the
  // automatic clipboard write succeeded — the popover's wording and its
  // Copy-link fallback row follow.
  const [captureConfirm, setCaptureConfirm] = useState<{
    url: string;
    copied: boolean;
  } | null>(null);
  const plotRef = useRef<TimeseriesPlotHandle>(null);
  const plotPanelRef = useRef<HTMLElement>(null);

  // --- Snapshot mode (plot-link, D4/D5) ----------------------------------------
  // The route carries the frozen definition's short code (`/explore/snapshot/
  // :code`); bare /explore has none. Outcomes are stored PER CODE (CR-2-1):
  // Back/Forward between codes re-applies the stored record — never a
  // refetch, and never another code's state under this URL.
  const { code } = useParams<{ code: string }>();
  const [snapshotOutcomes, setSnapshotOutcomes] = useState<
    Record<string, SnapshotOutcome>
  >({});
  // The code the seed effect last handled (CR-2-1's guards, both needed):
  // - StrictMode's double-effect and dep re-runs no-op against it (the
  //   toggleExpand precedent — no cancellation-on-cleanup);
  // - a code WITHOUT a stored outcome re-seeds on every visit: the ref keys
  //   "currently handling code X", never "ever fetched X".
  const snapshotFetchRef = useRef<string | null>(null);
  // Generation of the latest seed effect run: every run that takes over a
  // new code bumps it, and every async commit — the lookup's .then AND the
  // seed's loadSeries — carries the generation it started under and drops
  // when superseded (CR-2-1's late-commit race: capture → Back before the
  // lookup resolves must not write the abandoned code's state).
  const snapshotGenRef = useRef(0);
  // The generation token of the MOST RECENT loadSeries — the loader that
  // set the current seriesStatus 'loading' (CR-5-1). The bare branch
  // compares it against the current generation to tell a STRANDED 'loading'
  // (the latest loader's token was superseded by a code visit — its commit
  // is stale and will never land, so nothing else can release the status)
  // from a LIVE one (token === current: the loader is still in flight and
  // will settle the status itself — CR-3-2's no-bump-on-bare-navigation
  // keeps a code-route loader's token current across a navigation back).
  const lastLoadGenRef = useRef<number | null>(null);
  const snapshot: SnapshotOutcome | null =
    code === undefined ? null : (snapshotOutcomes[code] ?? { kind: 'loading' });
  // A seed is in flight (CR-2-2): the code has no stored outcome yet, and
  // the lookup — plus its imminent loadSeries — will overwrite the plot
  // state, so plot operations wait it out like any other busy window.
  const seeding = code !== undefined && snapshotOutcomes[code] === undefined;
  // The seeded baseline's frozen zoom window (epoch ms) — the seeded
  // session's INITIAL viewport (design D7's zoom refinement). Set when a
  // seed commits (null when the capture was unzoomed — always set, so a
  // previous code's window can never leak into the next), cleared when a
  // user plot operation commits: after that the session behaves like a
  // normal Explore (dygraphs' reset-zoom returns to the queried range —
  // the plot's own range).
  const [seededZoom, setSeededZoom] = useState<[number, number] | null>(null);

  // Clear-then-set so repeated identical messages still announce (live
  // regions only fire on DOM changes); the small delay avoids colliding
  // with in-flight focus/announcement speech (Modern Web Guidance).
  const announce = useCallback((text: string) => {
    setAnnouncement('');
    window.setTimeout(() => setAnnouncement(text), 60);
  }, []);

  const loadSeries = useCallback(
    async (
      channels: PlotChannel[],
      range: Range,
      opts?: {
        successMessage?: string;
        /** Bucket count for the query — committed with the series (capture freezes the triple). */
        buckets?: number;
        /** Commit plot state — invoked ONLY after the query succeeds. */
        onCommit?: () => void;
        /** Restore the prior plot state — invoked when the query fails. */
        onFailure?: () => void;
        /**
         * True when the caller's state was superseded while the query was
         * in flight (the seed's code changed mid-query, CR-2-1; an op
         * started before a route navigation, CR-3-2): every commit —
         * success AND failure — is then dropped SILENTLY (no announce, no
         * state mutation — the current route's state always wins), so a
         * stale lookup or op can never write over the newer code's route.
         * Adds commit only on success, so a dropped add simply commits
         * nothing; a dropped remove must NOT roll back the new state.
         */
        isStale?: () => boolean;
        /**
         * The generation token this loader started under — the same token
         * the isStale closure compares against (CR-5-1). Recorded in
         * lastLoadGenRef alongside the 'loading' status, so the bare
         * branch can tell a stranded status (superseded token — the
         * loader can never commit) from a live one (current token — it
         * will still settle). Every loader passes its token.
         */
        gen?: number;
      },
    ) => {
      const buckets = opts?.buckets ?? DEFAULT_BUCKETS;
      if (opts?.gen !== undefined) lastLoadGenRef.current = opts.gen;
      setSeriesStatus('loading');
      setSeriesError(null);
      try {
        const data = await fetchSeries(channels, range, buckets);
        if (opts?.isStale?.()) return;
        setSeries(data);
        setSeriesStatus('ok');
        // The committed (channels, range, buckets) triple stays consistent:
        // buckets move with the successful load, like the range commit.
        setQueriedBuckets(buckets);
        opts?.onCommit?.();
        if (opts?.successMessage) announce(opts.successMessage);
      } catch (err) {
        if (opts?.isStale?.()) return;
        const message = err instanceof Error ? err.message : String(err);
        // The previous chart stays visible on failure (US-ts.series); a
        // first-add failure leaves nothing plotted (US-ts.plot).
        setSeriesError(message);
        setSeriesStatus('error');
        opts?.onFailure?.();
        announce(message);
      }
    },
    [announce],
  );

  // Seed a snapshot-seeded session: one imperative lookup per code visit,
  // then the normal load-and-commit path with the FROZEN parameters (D2/D4 —
  // the open re-queries through the exact series path, error semantics
  // included). Optimistic commit with rollback, the removeChannel pattern:
  // leaving a failed seed committed would strand channels the user cannot
  // remove (no chips derive from a series that never loaded), and a dead end
  // is exactly what the not-found/failure states must never become.
  //
  // No cancellation on cleanup (the toggleExpand precedent): StrictMode's
  // double-effect must not cancel the one lookup the ref guard allows — the
  // ref makes re-runs no-ops, and the generation guard (CR-2-1) drops the
  // commits of any lookup whose code was superseded while in flight.
  // Invariant (CR-3-1, restated post-CR-5-1): every exit path from a seed
  // settles the series status — found hands it to its loadSeries (which
  // always commits or rolls back), and the not-found/error landings settle
  // it themselves. A stale drop leaves the status ALONE (the superseding
  // route owns it): on a code route the superseding seed's landing settles
  // what the drop stranded; on bare /explore — where CR-3-2 forbids the
  // generation bump that would force a settle — the bare branch's entry
  // settle does (CR-5-1).
  useEffect(() => {
    if (code === undefined) {
      // Leaving snapshot mode: the ref reset makes an in-flight lookup's
      // late commit stale (the guard below drops it), so an abandoned seed
      // never hijacks the bare session's plot. A seed that already
      // committed keeps its state — plot state is ephemeral by design —
      // and outcomes are stored per code, so a revisit re-applies or
      // re-seeds.
      snapshotFetchRef.current = null;
      // CR-5-1: settle a STRANDED 'loading' at bare entry. The double-
      // navigation interleave — an op in flight on bare → navigate to a
      // code (the generation bumps) → back to bare before the lookup
      // resolves — drops the op's late commit (stale token) AND the code's
      // lookup (the ref guard) WITHOUT touching the status: nothing in
      // flight can ever release it, and bare /explore strands frozen
      // ('loading' forever — the busy guards swallow every op). The gate
      // mirrors CR-3-1's stranded precondition plus the generation check:
      // only a 'loading' whose latest loader is SUPERSEDED
      // (lastLoadGenRef ≠ current) is stranded — a live loader (token
      // current: an op started on bare and never navigated away, or a
      // code-route loader across CR-3-2's no-bump navigation) will still
      // settle itself and must not be clobbered. The settle releases ONLY
      // the status, to the value the surviving plot state actually shows:
      // the dropped ops committed nothing (adds/reloads commit on success
      // only), so the session's real state is its pre-op state — a settled
      // prior plot ('ok': the user's chart survives the detour, the
      // CR-2-2 gate's own principle) or an empty session ('idle': the
      // re-apply reset's value). Late resolves after the settle are
      // status-neutral by construction: every drop path returns before
      // touching the status.
      if (
        seriesStatus === 'loading' &&
        lastLoadGenRef.current !== snapshotGenRef.current
      ) {
        setSeriesStatus(series !== null ? 'ok' : 'idle');
      }
      return;
    }
    if (snapshotFetchRef.current === code) return; // StrictMode/dep re-run
    snapshotFetchRef.current = code;
    // Claim the generation BEFORE any async work: every superseding run
    // bumps it, so commits from here on are dropped once the code moves on.
    const gen = ++snapshotGenRef.current;
    const stored = snapshotOutcomes[code];
    if (stored) {
      // Back/Forward to a previously-visited code: re-apply its stored
      // outcome — no refetch. The plot state is re-derived from the record
      // (found → the frozen triple) or reset (not-found/error → a normal,
      // empty Explore), so another code's channels can never strand under
      // this URL (CR-2-1's permanent-"loading" failure mode).
      if (stored.kind === 'found') {
        const channels = toPlotChannels(stored.snapshot.channels);
        const range: Range = {
          from: stored.snapshot.from,
          to: stored.snapshot.to,
        };
        setPlotChannels(channels);
        setQueriedRange(range);
        void loadSeries(channels, range, {
          buckets: stored.snapshot.buckets,
          gen,
          isStale: () => snapshotGenRef.current !== gen,
          // The frozen zoom window becomes the re-applied session's initial
          // viewport (D7 zoom refinement) — committed in the same batch as
          // the series, so the graph's (re)creation applies it right away.
          // Always set (null when unzoomed): the previous code's window
          // must not leak into this one.
          onCommit: () => setSeededZoom(snapshotZoomWindow(stored.snapshot)),
          onFailure: () => {
            // Roll back to EMPTY, not to the prior state: the previous
            // code's channels would be stranded chips under this URL.
            setPlotChannels([]);
            setQueriedRange(null);
            setSeries(null);
            setQueriedBuckets(DEFAULT_BUCKETS);
          },
        });
      } else {
        // not-found / error: no plot to derive — reset to the normal, empty
        // Explore under the stored callout.
        setPlotChannels([]);
        setQueriedRange(null);
        setSeries(null);
        setSeriesStatus('idle');
        setSeriesError(null);
        setQueriedBuckets(DEFAULT_BUCKETS);
      }
      return;
    }
    void client
      .query(plotSnapshotQuery, { code })
      .toPromise()
      .then((result) => {
        // Stale-commit guard (CR-2-1): the generation covers code→code
        // supersessions; the ref check also covers leaving snapshot mode
        // (the ref resets to null there), so a lookup abandoned mid-flight
        // never writes its state over the session it navigated away from.
        if (snapshotGenRef.current !== gen || snapshotFetchRef.current !== code)
          return;
        // EVERY exit path from a seed settles the status (CR-3-1). If the
        // previous route left a series query in flight (seriesStatus
        // 'loading'), that query is now stale — this seed's generation
        // claim supersedes it — and its commit is dropped silently. Without
        // a settle here the workspace strands in permanent 'loading':
        // frozen spinner, Reload/Snapshot/chip-remove disabled, re-adds
        // swallowed by the idempotency guard. The not-found/error landings
        // below roll the abandoned seed's optimistic plot state back to
        // EMPTY and release the status; a SETTLED previous state is left
        // alone — the user's plot survives a not-found detour (the CR-2-2
        // seed window). The closure's seriesStatus is the landing-time
        // truth: plot operations are blocked while a seed is in flight, and
        // an abandoned query can never commit as non-stale, so the status
        // cannot change mid-window.
        const settleAbandonedSeed = () => {
          if (seriesStatus !== 'loading') return;
          setPlotChannels([]);
          setQueriedRange(null);
          setSeries(null);
          setSeriesStatus('idle');
          setSeriesError(null);
          setQueriedBuckets(DEFAULT_BUCKETS);
        };
        if (result.error) {
          const message = result.error.message;
          setSnapshotOutcomes((prev) => ({
            ...prev,
            [code]: { kind: 'error', message },
          }));
          // The loud states announce too (CR-2-8 — the capture/lookup
          // paths' announce-both pattern; the Alert's role="alert" is
          // assertive, the live region polite).
          announce(message);
          settleAbandonedSeed();
          return;
        }
        const snap = result.data?.plotSnapshot;
        if (!snap) {
          // Unknown code: "Snapshot not found — exploring live data"; the
          // session is a normal, fully usable Explore.
          setSnapshotOutcomes((prev) => ({
            ...prev,
            [code]: { kind: 'not-found' },
          }));
          announce('Snapshot not found — exploring live data');
          settleAbandonedSeed();
          return;
        }
        setSnapshotOutcomes((prev) => ({
          ...prev,
          [code]: { kind: 'found', snapshot: snap },
        }));
        const channels = toPlotChannels(snap.channels);
        const range: Range = { from: snap.from, to: snap.to };
        setPlotChannels(channels);
        setQueriedRange(range);
        void loadSeries(channels, range, {
          buckets: snap.buckets,
          gen,
          isStale: () => snapshotGenRef.current !== gen,
          // The frozen zoom window becomes the seeded session's initial
          // viewport (D7 zoom refinement) — committed in the same batch as
          // the series, so the graph's (re)creation applies it right away
          // (dygraphs clears dateWindow_ on recreation, so the window has
          // to ride the commit, not a post-hoc handle call). Always set
          // (null when unzoomed): the previous code's window must not leak.
          onCommit: () => setSeededZoom(snapshotZoomWindow(snap)),
          onFailure: () => {
            // The loud-failure path (a frozen channel's run was deleted):
            // the series callout names the problem and the strip stays.
            // Roll back to EMPTY, not to the prior state (CR-3-5 — the
            // re-apply path's rationale, now shared by both seed-failure
            // paths): the prior state can be another session's — or another
            // code's — plot state under this URL. The workspace lands on a
            // clean, fully usable Explore.
            setPlotChannels([]);
            setQueriedRange(null);
            setSeries(null);
            setQueriedBuckets(DEFAULT_BUCKETS);
          },
        });
      });
    // The ref guard makes re-runs no-ops; seriesStatus feeds the CR-3-1
    // settle and series the CR-5-1 bare-entry settle (the status is frozen
    // while a seed is in flight, so this effect-run's closure is the
    // landing-time truth).
  }, [code, snapshotOutcomes, loadSeries, seriesStatus, series, announce]);

  // --- ?run= entry hint (bare /explore only, D6) --------------------------------
  // One run uuid as an entry hint: auto-expand that run in the tree (the
  // existing lazy-fetch path; channelFetchRef keeps it from double-fetching).
  // NOTHING is auto-plotted — a run can hold hundreds of channels and
  // plotting stays the deliberate select-vs-add action. Unknown id → ignored
  // silently. Read once per mount; a snapshot code already carries its run
  // context, so the hint never applies on the snapshot route.
  const [searchParams] = useSearchParams();
  const runHintDoneRef = useRef(false);
  useEffect(() => {
    if (code !== undefined || runHintDoneRef.current) return;
    const runId = searchParams.get('run');
    if (runId === null) {
      runHintDoneRef.current = true;
      return;
    }
    // Wait for the runs list to settle before matching the hint.
    if (runsState.fetching && !runsState.data) return;
    runHintDoneRef.current = true;
    // Expand-only: a run the user already expanded stays as it is.
    if (!expandedRuns[runId] && runs.some((r) => r.id === runId)) {
      toggleExpand(runId);
    }
  }, [code, searchParams, runsState, runs, expandedRuns, toggleExpand]);

  const addChannel = useCallback(
    (channel: PlotChannel) => {
      if (plotChannels.some((c) => c.id === channel.id)) return; // idempotent
      // One plot operation at a time (round 2, R2-1's race class; CR-2-2
      // extends the window over the capture/seed transitions): a query, a
      // capture, or a seed in flight owns the plot state — concurrent
      // adds/removes would commit or roll back over each other's work (the
      // stranded-unremovable-chip class). The loading spinner is the visual
      // feedback; the announcement covers assistive tech.
      if (seriesStatus === 'loading' || capturing || seeding) {
        announce('Plot is updating — try again shortly');
        return;
      }
      const next = [...plotChannels, channel];
      const range = plotRange(next, queriedRange);
      // Query first, commit plot state only on success (R-4, review round
      // 1): a failed add must not leave the channel in plotChannels —
      // there is no chip to remove it, and the idempotency guard above
      // would swallow the retry silently. On failure the error callout
      // explains, and adding again re-attempts.
      // CR-3-2: the generation guard extends to the op paths (see
      // loadSeries' isStale) — an add superseded by a route navigation is
      // dropped silently; the current route's state always wins.
      const gen = snapshotGenRef.current;
      void loadSeries(next, range, {
        successMessage: `Added ${channel.name} to plot`,
        gen,
        isStale: () => snapshotGenRef.current !== gen,
        onCommit: () => {
          setPlotChannels(next);
          setQueriedRange(range);
          // A user operation: the session is a normal Explore from here —
          // the seeded frozen zoom must not ride the graph recreation.
          setSeededZoom(null);
        },
      });
    },
    [
      plotChannels,
      queriedRange,
      loadSeries,
      seriesStatus,
      capturing,
      seeding,
      announce,
    ],
  );

  const removeChannel = useCallback(
    (id: string) => {
      // One plot operation at a time (round 2, R2-1; CR-2-2 extends the
      // window): see addChannel.
      if (seriesStatus === 'loading' || capturing || seeding) {
        announce('Plot is updating — try again shortly');
        return;
      }
      const target = plotChannels.find((c) => c.id === id);
      if (!target) return;
      const next = plotChannels.filter((c) => c.id !== id);
      if (next.length === 0) {
        // Last channel: nothing to query — commit immediately.
        setPlotChannels(next);
        setQueriedRange(null);
        setSeries(null);
        setSeriesStatus('idle');
        setSeriesError(null);
        setSeededZoom(null);
        return;
      }
      const prevChannels = plotChannels;
      const prevRange = queriedRange;
      const range = queriedRange ?? plotRange(next, null);
      // Optimistic removal, rolled back on failure (R-4, review round 1):
      // chips derive from the queried series, so a failed re-query would
      // otherwise leave the removed channel's chip behind with a dead
      // remove button (the guard above cannot find the target in
      // plotChannels anymore).
      // CR-3-2: the generation guard extends to the op paths (see
      // loadSeries' isStale). A removal superseded by a route navigation
      // is dropped silently — and critically its onFailure never fires,
      // so it can NOT roll back the new code's committed state (the
      // optimistic commit above is overwritten by the seed that lands).
      setPlotChannels(next);
      setQueriedRange(range);
      const gen = snapshotGenRef.current;
      void loadSeries(next, range, {
        successMessage: `Removed ${target.name} from plot`,
        gen,
        isStale: () => snapshotGenRef.current !== gen,
        // A user operation: the seeded frozen zoom must not ride the
        // graph recreation (see addChannel).
        onCommit: () => setSeededZoom(null),
        onFailure: () => {
          setPlotChannels(prevChannels);
          setQueriedRange(prevRange);
        },
      });
    },
    [
      plotChannels,
      queriedRange,
      loadSeries,
      seriesStatus,
      capturing,
      seeding,
      announce,
    ],
  );

  const reloadAtRange = useCallback(() => {
    const visible = plotRef.current?.getVisibleXRange();
    if (!visible || plotChannels.length === 0) return;
    // One plot operation at a time (round 2, R2-1; CR-2-2 extends the
    // window): a zoom re-query must not interleave with an in-flight
    // add/remove, capture, or seed.
    if (seriesStatus === 'loading' || capturing || seeding) {
      announce('Plot is updating — try again shortly');
      return;
    }
    const range: Range = {
      from: toRFC3339(visible[0] / 1000),
      to: toRFC3339(visible[1] / 1000),
    };
    const prevRange = queriedRange;
    // The range commit moves into the success path (the add/remove
    // onCommit/onFailure pattern — plot-link's adjacent-wart fix): a failed
    // zoom re-query must not leave the caption showing the new range over
    // stale data. Capture freezes the (channels, range, buckets) triple and
    // the seeded session's first query uses exactly it, so the committed
    // state has to be consistent.
    // CR-3-2: the generation guard extends to the op paths (see
    // loadSeries' isStale) — a reload superseded by a route navigation is
    // dropped silently (no range commit, no rollback, no announce).
    const gen = snapshotGenRef.current;
    void loadSeries(plotChannels, range, {
      successMessage: 'Plot re-queried at the current range',
      gen,
      isStale: () => snapshotGenRef.current !== gen,
      onCommit: () => {
        setQueriedRange(range);
        // A user operation: the seeded frozen zoom must not ride the
        // graph recreation (see addChannel).
        setSeededZoom(null);
      },
      onFailure: () => setQueriedRange(prevRange),
    });
  }, [
    plotChannels,
    queriedRange,
    loadSeries,
    seriesStatus,
    capturing,
    seeding,
    announce,
  ]);

  // --- Snapshot capture (plot-link, D7 one-click) ------------------------------
  // Enabled only on a settled, non-empty plot — the one-plot-operation-at-a-
  // time rule (busy = disabled) extends to capture. One click freezes the
  // plot definition (channels + the QUERIED range + buckets, plus the
  // visible zoom window when the user is zoomed — D7's zoom refinement)
  // under a fresh short code, copies the link (best-effort — the click
  // gesture satisfies the browser's user-activation requirement),
  // announces it, and confirms in the popover anchored to the button
  // (round 6 — the Copy-link row is the clipboard-refused fallback).
  // Capture is NON-MUTATING and repeatable (Mark, 2026-12-06, playing with
  // the demo): no navigation, no re-query, no redraw, no zoom change — the
  // user stays on the current page and may capture as often as they like,
  // each click minting a new snapshot. Failure is a callout with nothing
  // stored, and the same click retries.
  const capturePlot = useCallback(async () => {
    if (
      capturing ||
      // CR-2-2: the seed transition overwrites the plot state — capturing
      // mid-seed would freeze whatever half-committed state is on screen.
      seeding ||
      plotChannels.length === 0 ||
      seriesStatus !== 'ok' ||
      !queriedRange
    ) {
      return;
    }
    setCapturing(true);
    setCaptureError(null);
    try {
      // from/to are the QUERIED range the session holds — never the zoom
      // window ("the query range should be the same after a snapshot for
      // the current user and even for the snapshot", Mark, 2026-12-06).
      // The visible zoom window rides alongside when the user is zoomed
      // (the same ms→RFC3339 conversion reloadAtRange uses); unzoomed,
      // both fields are omitted. The guard drops a half-specified window
      // — the server validates both-or-neither anyway.
      const zoom = plotRef.current?.getZoomedXRange();
      const input = {
        channelIds: plotChannels.map((c) => c.id),
        from: queriedRange.from,
        to: queriedRange.to,
        buckets: queriedBuckets,
        ...(zoom && Number.isFinite(zoom[0]) && Number.isFinite(zoom[1])
          ? {
              zoomFrom: toRFC3339(zoom[0] / 1000),
              zoomTo: toRFC3339(zoom[1] / 1000),
            }
          : {}),
      };
      const result = await client
        .mutation(createPlotSnapshotDocument, { input })
        .toPromise();
      if (result.error) throw new Error(result.error.message);
      const code = result.data?.createPlotSnapshot.code;
      if (!code) throw new Error('Snapshot capture returned no code');
      const url = `${window.location.origin}/explore/snapshot/${code}`;
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(url);
          copied = true;
        }
      } catch {
        // Clipboard refused (permissions, non-secure origin) — the
        // popover's Copy-link row is the fallback.
      }
      announce(
        copied
          ? 'Snapshot created — link copied'
          : 'Snapshot created — use Copy link in the popover',
      );
      // Confirm in the popover anchored to the button (round 6). Nothing
      // else changes: no navigation, no re-query, no redraw, no
      // zoom/reset-zoom change (D7's non-mutating capture). The user stays
      // and can capture again — each success re-shows the popover with the
      // latest link.
      setCaptureConfirm({ url, copied });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCaptureError(message);
      announce(message);
    } finally {
      setCapturing(false);
    }
  }, [
    capturing,
    seeding,
    plotChannels,
    seriesStatus,
    queriedRange,
    queriedBuckets,
    announce,
  ]);

  // --- Drag to plot (design D9: pointer events, not HTML5 DnD) ----------------
  const [dropActive, setDropActive] = useState(false);
  const [dropHover, setDropHover] = useState(false);

  const overPlotPanel = (x: number, y: number) => {
    const rect = plotPanelRef.current?.getBoundingClientRect();
    return (
      !!rect &&
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom
    );
  };

  const startDrag = useCallback(
    (channel: PlotChannel, event: React.PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault(); // no text selection / native drag artifacts
      const startX = event.clientX;
      const startY = event.clientY;
      const pointerId = event.pointerId;
      let active = false;

      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        if (!active) {
          // 4px threshold: a click on the grip must not start a drag.
          if (
            Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) <
            4
          ) {
            return;
          }
          active = true;
          setDropActive(true);
          document.body.style.cursor = 'grabbing';
        }
        const over = overPlotPanel(moveEvent.clientX, moveEvent.clientY);
        setDropHover((prev) => (prev === over ? prev : over));
      };
      const finish = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        cleanup();
        document.body.style.cursor = '';
        setDropActive(false);
        setDropHover(false);
        if (active && overPlotPanel(upEvent.clientX, upEvent.clientY)) {
          addChannel(channel);
        }
      };
      const cancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        // The browser took the gesture over: abort, never plot.
        cleanup();
        document.body.style.cursor = '';
        setDropActive(false);
        setDropHover(false);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', cancel);
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', cancel);
      event.currentTarget.setPointerCapture?.(pointerId);
    },
    [addChannel],
  );

  // --- Inspector -------------------------------------------------------------
  const [inspectorOpen, setInspectorOpen] = useState(true);
  useEffect(() => {
    // Auto-collapse below ~1100px (US-ts.inspect); re-opening is manual.
    const mq = window.matchMedia('(max-width: 1100px)');
    const apply = () => {
      if (mq.matches) setInspectorOpen(false);
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  // --- Splitters ---------------------------------------------------------------
  const [treeWidth, setTreeWidth] = usePersistedWidth(
    'tree-width',
    300,
    200,
    500,
  );
  const [inspectorWidth, setInspectorWidth] = usePersistedWidth(
    'inspector-width',
    300,
    240,
    600,
  );

  // --- Derived plot data -------------------------------------------------------
  const plottedIds = useMemo(
    () => new Set((series ?? []).map((s) => s.channel.id)),
    [series],
  );
  const labelsById = useMemo(() => {
    const labels = seriesLabels(plotChannels);
    return new Map(plotChannels.map((c, i) => [c.id, labels[i] as string]));
  }, [plotChannels]);
  const chips = useMemo(
    () =>
      (series ?? []).map((s) => ({
        id: s.channel.id,
        label: labelsById.get(s.channel.id) ?? s.channel.name,
      })),
    [series, labelsById],
  );
  const hasData = useMemo(
    () => (series ?? []).some((s) => s.values.some((v) => v !== null)),
    [series],
  );

  const caption =
    plotChannels.length === 0
      ? 'Nothing plotted yet.'
      : [
          chips.map((chip) => chip.label).join(' · '),
          queriedRange
            ? formatUtcRange(queriedRange.from, queriedRange.to)
            : '',
          `${queriedBuckets} buckets`,
        ]
          .filter(Boolean)
          .join(' · ');

  return (
    <>
      <Nav />
      <main className="flex h-[calc(100dvh-2.75rem)] w-full">
        <h1 className="sr-only">Explore</h1>

        {/* Channel tree pane */}
        <section
          aria-label="Channel tree"
          style={{ width: treeWidth }}
          className="flex min-h-0 min-w-0 shrink-0 flex-col border-r"
        >
          {runsState.error && !runsState.data ? (
            <Alert variant="destructive" className="m-2">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription>{runsState.error.message}</AlertDescription>
            </Alert>
          ) : runs.length === 0 && runsState.fetching ? (
            <div className="grid flex-1 place-items-center">
              <Spinner className="size-4" />
            </div>
          ) : runs.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">No runs yet.</p>
          ) : (
            <ChannelTree
              runs={runs}
              filter={filter}
              onFilterChange={setFilter}
              expandedRuns={expandedRuns}
              channelsByRun={channelsByRun}
              selection={selection}
              plottedChannelIds={plottedIds}
              onSelect={setSelection}
              onToggleExpand={toggleExpand}
              onAddToPlot={addChannel}
              onDragStart={startDrag}
            />
          )}
        </section>

        <Splitter
          label="Channel tree width"
          side="left"
          width={treeWidth}
          min={200}
          max={500}
          onWidthChange={setTreeWidth}
        />

        {/* Plot pane — also the drop target while dragging a channel */}
        <section
          ref={plotPanelRef}
          aria-label="Plot"
          data-dropping={
            dropActive ? (dropHover ? 'over' : 'target') : undefined
          }
          className={cn(
            'relative flex min-w-0 flex-1 flex-col',
            dropActive && 'ring-2 ring-link/70 ring-inset',
            dropActive && dropHover && 'bg-accent/50',
          )}
        >
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => plotRef.current?.resetZoom()}
              disabled={plotChannels.length === 0}
            >
              <MagnifyingGlassMinusIcon
                aria-hidden="true"
                data-icon="inline-start"
              />
              Reset zoom
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={reloadAtRange}
              disabled={
                plotChannels.length === 0 ||
                seriesStatus === 'loading' ||
                capturing ||
                seeding
              }
            >
              {seriesStatus === 'loading' ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <ArrowClockwiseIcon
                  aria-hidden="true"
                  data-icon="inline-start"
                />
              )}
              Reload at this range
            </Button>
            <CapturePopover
              open={captureConfirm !== null}
              onOpenChange={(open) => {
                if (!open) setCaptureConfirm(null);
              }}
              url={captureConfirm?.url ?? ''}
              copied={captureConfirm?.copied ?? false}
              announce={announce}
            >
              <Button
                variant="outline"
                size="sm"
                onClick={() => void capturePlot()}
                disabled={
                  capturing ||
                  seeding ||
                  plotChannels.length === 0 ||
                  seriesStatus !== 'ok'
                }
              >
                {capturing ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <CameraIcon aria-hidden="true" data-icon="inline-start" />
                )}
                Snapshot
              </Button>
            </CapturePopover>
          </div>

          {snapshot?.kind === 'not-found' && (
            <Alert className="mx-2 mt-2 shrink-0">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription>
                Snapshot not found — exploring live data
              </AlertDescription>
            </Alert>
          )}
          {snapshot?.kind === 'error' && (
            <Alert variant="destructive" className="mx-2 mt-2 shrink-0">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription>{snapshot.message}</AlertDescription>
            </Alert>
          )}
          {captureError && (
            <Alert variant="destructive" className="mx-2 mt-2 shrink-0">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription>
                Snapshot not captured: {captureError}
              </AlertDescription>
            </Alert>
          )}
          {/* Round 6: no snapshot-specific chrome in the seeded view —
              the recipient's session is indistinguishable from a
              self-built one; the URL is the only provenance. The capture
              popover (above) is the only snapshot UI. */}

          {chips.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-2 py-1">
              <span className="text-xs text-muted-foreground">plotted:</span>
              {chips.map((chip) => (
                <span
                  key={chip.id}
                  className="inline-flex items-center gap-0.5 border bg-muted py-0.5 pl-1.5 text-xs"
                >
                  {chip.label}
                  {/* Busy = disabled, matching the Reload button's
                      affordance: one plot operation at a time (round-2
                      R2-1; CR-2-2 extends the window over capture/seed
                      transitions). The chip stays visible (the chart is
                      kept during a re-query) but cannot be removed
                      mid-transition — disabled also keeps it out of the
                      tab order, so keyboard activation can't race either. */}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${chip.label} from plot`}
                    onClick={() => removeChannel(chip.id)}
                    disabled={
                      seriesStatus === 'loading' || capturing || seeding
                    }
                  >
                    <XIcon aria-hidden="true" className="size-3" />
                  </Button>
                </span>
              ))}
            </div>
          )}

          <figure className="m-0 flex min-h-0 flex-1 flex-col">
            <figcaption className="shrink-0 px-2 py-1 text-xs text-muted-foreground">
              {caption}
            </figcaption>
            <div className="relative min-h-0 flex-1">
              {seriesStatus === 'error' && (
                <Alert
                  variant="destructive"
                  className="absolute inset-x-2 top-2 z-20"
                >
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{seriesError}</AlertDescription>
                </Alert>
              )}
              {plotChannels.length === 0 ? (
                <div className="grid h-full place-items-center px-4 text-center text-sm text-muted-foreground">
                  Drag a channel here, or select one and press +
                </div>
              ) : seriesStatus === 'loading' && !series ? (
                <div className="grid h-full place-items-center">
                  <Spinner className="size-5" />
                </div>
              ) : !series ? null : !hasData ? (
                <div className="grid h-full place-items-center px-4 text-center text-sm text-muted-foreground">
                  No samples in this range.
                </div>
              ) : (
                <>
                  {seriesStatus === 'loading' && (
                    <div className="absolute inset-0 z-10 grid place-items-center bg-background/60">
                      <Spinner className="size-5" />
                    </div>
                  )}
                  <TimeseriesPlot
                    ref={plotRef}
                    channels={plotChannels}
                    series={series}
                    initialDateWindow={seededZoom}
                  />
                </>
              )}
            </div>
          </figure>
        </section>

        {inspectorOpen && (
          <Splitter
            label="Inspector width"
            side="right"
            width={inspectorWidth}
            min={240}
            max={600}
            onWidthChange={setInspectorWidth}
          />
        )}
        <ExploreInspector
          open={inspectorOpen}
          width={inspectorWidth}
          selection={selection}
          plottedIds={plottedIds}
          onAddToPlot={addChannel}
          onRemoveFromPlot={removeChannel}
          onToggleCollapsed={() => setInspectorOpen(false)}
        />
        {!inspectorOpen && (
          <InspectorRail onOpen={() => setInspectorOpen(true)} />
        )}
      </main>

      {/* Single polite status region (registered on load, per the guidance). */}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </>
  );
}

export default Explore;
