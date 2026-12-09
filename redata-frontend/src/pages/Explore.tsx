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
  runQuery,
  runChannelsQuery,
  runStreamsQuery,
  createPlotSnapshotDocument,
  plotSnapshotQuery,
} from '@/api/operations';
import { client } from '@/api/client';
import {
  DEFAULT_BUCKETS,
  densityCappedBuckets,
  fetchSeries,
  finestSampleIntervalMs,
  fullRunBounds,
  parseEpochUs,
  plotRange,
  plotQueryRange,
  seriesLabels,
  toPlotChannels,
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
  type StreamLoadState,
  type TreeSelection,
} from '@/components/ChannelTree';
import { nodeKey, type TreeNodeRef } from '@/lib/treeKeys';
import { CapturePopover } from '@/components/CapturePopover';
import { ExploreInspector, InspectorRail } from '@/components/ExploreInspector';
import {
  RunSelectorDialog,
  type RunDetails,
  type RunOption,
} from '@/components/RunSelectorDialog';
import { Splitter } from '@/components/Splitter';
import { usePersistedWidth } from '@/lib/usePersistedWidth';
import TimeseriesPlot, {
  type TimeseriesPlotHandle,
} from '@/components/TimeseriesPlot';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useInertBackground } from '@/a11y/useInertBackground';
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
  const fromUs = parseEpochUs(snap.zoomFrom);
  const toUs = parseEpochUs(snap.zoomTo);
  if (fromUs === null || toUs === null || fromUs >= toUs) return null;
  return [fromUs / 1000, toUs / 1000];
}

/**
 * Explore (`/explore`): channel tree · plot · inspector (the approved
 * mockups). Plotting is an explicit action — drag the grip, the node's `+`,
 * the inspector button, or Enter/Space on a focused channel; selecting a
 * node only drives the inspector (the accident guard, US-ts.plot).
 */
function Explore() {
  // The full run list feeds the selector dialog and the ?run= entry match;
  // the tree itself shows only the scoped runs (D11). The limit is the
  // server's max — the dialog's searchable list should reach every run.
  const [runsState] = useQuery({ query: runsQuery, variables: { limit: 500 } });
  const runs = useMemo<RunNodeData[]>(
    () => (runsState.data?.runs ?? []).map((r) => ({ id: r.id, name: r.name })),
    [runsState.data],
  );
  // The selector dialog's list: same runs, plus the system name the tree
  // groups by (runsQuery already carries it).
  const runOptions = useMemo<RunOption[]>(
    () =>
      (runsState.data?.runs ?? []).map((r) => ({
        id: r.id,
        name: r.name,
        systemName: r.system?.name ?? null,
      })),
    [runsState.data],
  );
  // The dialog's detail-panel loader: one run's facts (runQuery) plus its
  // stream/channel counts (runStreamsQuery — Stream.channelCount summed).
  // The dialog caches per run for its open session; a failed load resolves
  // null (the panel says so) rather than throwing at it.
  const loadRunDetails = useCallback(
    async (runId: string): Promise<RunDetails | null> => {
      const [runResult, streamsResult] = await Promise.all([
        client.query(runQuery, { id: runId }).toPromise(),
        client.query(runStreamsQuery, { runId }).toPromise(),
      ]);
      if (runResult.error || !runResult.data?.run) return null;
      const run = runResult.data.run;
      const streams = streamsResult.error
        ? []
        : (streamsResult.data?.runStreams ?? []);
      return {
        started: run.createdAt,
        updated: run.updatedAt,
        systemName: run.system?.name ?? null,
        properties: run.properties.map((p) => ({
          name: p.name,
          value: p.value,
        })),
        streams: streams.length,
        channels: streams.reduce((sum, s) => sum + s.channelCount, 0),
      };
    },
    [],
  );

  // --- Tree state (D7/D11) ---------------------------------------------------
  const [filter, setFilter] = useState('');
  // D11: the tree is scoped — empty by default, seeded by the ?run= entry,
  // grown by the selector dialog, and unioned with a snapshot session's own
  // runs. Session state (not URL-persisted in this slice).
  const [scopedRunIds, setScopedRunIds] = useState<string[]>([]);
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  const scopedRuns = useMemo<RunNodeData[]>(() => {
    const byId = new Map(runs.map((r) => [r.id, r]));
    return scopedRunIds
      .map((id) => byId.get(id))
      .filter((r): r is RunNodeData => r !== undefined);
  }, [runs, scopedRunIds]);
  // Expansion by node key: `run:<id>` or `node:<runId>:<qualified path>`.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Lazy loads: the run's stream skeleton, and each stream's channels (the
  // implicit stream's channels load with the skeleton — D7).
  const [streamsByRun, setStreamsByRun] = useState<
    Record<string, StreamLoadState>
  >({});
  const [channelsByStream, setChannelsByStream] = useState<
    Record<string, ChannelLoadState>
  >({});
  const [selection, setSelection] = useState<TreeSelection | null>(null);

  // Fetch guards (`streams:<runId>` / `channels:<streamId>`): each key
  // fetches once per session; re-expands serve the stored state.
  const treeFetchRef = useRef<Set<string>>(new Set());

  const fetchChannels = useCallback((runId: string, streamId: string) => {
    const key = `channels:${streamId}`;
    if (treeFetchRef.current.has(key)) return;
    treeFetchRef.current.add(key);
    setChannelsByStream((prev) => ({ ...prev, [streamId]: { loading: true } }));
    void client
      .query(runChannelsQuery, { runId, streamId })
      .toPromise()
      .then((result) => {
        setChannelsByStream((prev) => ({
          ...prev,
          [streamId]: result.error
            ? { loading: false, error: result.error.message }
            : { loading: false, channels: result.data?.runChannels ?? [] },
        }));
      });
  }, []);

  const toggleExpand = useCallback(
    (node: TreeNodeRef) => {
      const key = nodeKey(node);
      setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
      if (node.kind === 'run') {
        const sKey = `streams:${node.runId}`;
        if (treeFetchRef.current.has(sKey)) return;
        treeFetchRef.current.add(sKey);
        setStreamsByRun((prev) => ({
          ...prev,
          [node.runId]: { loading: true },
        }));
        void client
          .query(runStreamsQuery, { runId: node.runId })
          .toPromise()
          .then((result) => {
            if (result.error) {
              // Narrowed OUT of the closure: property narrowing does not
              // survive into the setStreamsByRun updater, so bind the
              // message first.
              const message = result.error.message;
              setStreamsByRun((prev) => ({
                ...prev,
                [node.runId]: { loading: false, error: message },
              }));
              return;
            }
            const streams = result.data?.runStreams ?? [];
            setStreamsByRun((prev) => ({
              ...prev,
              [node.runId]: { loading: false, streams },
            }));
            // The implicit stream's channels render directly under the run:
            // load them with the skeleton so a legacy single-stream run looks
            // exactly as it always did (D7). The server hides zero-channel
            // streams, so an implicit entry always has channels to load.
            const implicit = streams.find((s) => s.label === '');
            if (implicit) fetchChannels(node.runId, implicit.id);
          });
      } else if (node.kind === 'stream' && node.streamId) {
        fetchChannels(node.runId, node.streamId);
      }
      // Groups are display-only (D7): no fetch, just expansion state.
    },
    [fetchChannels],
  );

  // --- Plot state ------------------------------------------------------------
  const [plotChannels, setPlotChannels] = useState<PlotChannel[]>([]);

  // The snapshot seed is the ONE plot-entry path whose channels did not
  // come from the tree, so its scope union lives HERE — called in the same
  // batch as setPlotChannels on both seed-success paths. It used to be a
  // reactive effect on [plotChannels]: since the D11 amendment made scope
  // grow AND shrink, that effect resurrected a run the user removed from
  // scope on any later plot change (CR-4-1 — removing a chip, or an
  // inspector add of a channel whose run is out of scope, silently re-added
  // the run to the tree). Scope now changes only at the explicit entry
  // points: the ?run= seed, the selector dialog, the snapshot seed, and
  // removeRunFromScope.
  const scopePlottedRuns = useCallback((channels: PlotChannel[]) => {
    setScopedRunIds((prev) => {
      const missing = [
        ...new Set(channels.map((c) => c.runId)),
      ].filter((id) => !prev.includes(id));
      return missing.length === 0 ? prev : [...prev, ...missing];
    });
  }, []);
  const [queriedRange, setQueriedRange] = useState<Range | null>(null);
  // The bucket count the current series was queried at (capture freezes this
  // triple). Live queries derive it from the plot's measured width (D1); a
  // snapshot seeded from a captured definition replays its own stored count
  // (D6) — so the committed value is whichever the last successful load
  // actually used, and capture stores exactly that.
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
  // normal Explore (the plot's reset-zoom returns to the queried range —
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
        /**
         * Bucket count for the query — committed with the series (capture
         * freezes the triple). ONLY the snapshot-seed paths pass it (the
         * snapshot's STORED count — replay fidelity, D6); every live query
         * omits it and the loader derives the count from the plot's
         * measured width (D1, below).
         */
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
      // The bucket count actually queried (plot-resolution D1/D6): the
      // snapshot-seed path passes its STORED count (opts.buckets — the
      // recipient's window size must not alter the cited resolution);
      // every LIVE query (the first add, channel adds, "Reload at this
      // range") derives one bucket per pixel column from the plot's
      // measured width — falling back to DEFAULT_BUCKETS only before the
      // first measurement (no plot mounted yet, or jsdom's zero-width
      // container). The density floor then caps the count at what the span
      // can fill at the finest plotted sample interval: buckets below that
      // width come back EMPTY — nulls that break the line and the band, the
      // fragmentation deep zoom used to show — and the cap is deterministic
      // from the channels' rows and the range, so replay re-derives the same
      // grid. The committed triple below records whichever count was used,
      // so a live capture stores the effective number; for widths above the
      // server's MaxBuckets clamp it records the requested (pre-clamp)
      // count — ClampBuckets is deterministic and shared with capture, so
      // replay re-clamps identically and stays faithful.
      const derived =
        opts?.buckets ??
        plotRef.current?.getPlotWidth() ??
        DEFAULT_BUCKETS;
      const buckets = densityCappedBuckets(channels, range, derived);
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
        // Same batch as the channels (CR-4-1): the seed IS a scope entry.
        scopePlottedRuns(channels);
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
        // Same batch as the channels (CR-4-1): the seed IS a scope entry.
        scopePlottedRuns(channels);
        setQueriedRange(range);
        void loadSeries(channels, range, {
          buckets: snap.buckets,
          gen,
          isStale: () => snapshotGenRef.current !== gen,
          // The frozen zoom window becomes the seeded session's initial
          // viewport (D7 zoom refinement) — committed in the same batch as
          // the series, so the plot's (re)creation applies it right away
          // (uPlot's scale window is per-creation, so the window has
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
  }, [code, snapshotOutcomes, loadSeries, seriesStatus, series, announce, scopePlottedRuns]);

  // --- ?run= entry (bare /explore only, D11) ---------------------------------
  // One run uuid scopes the tree to that run alone — the run page's deep
  // link carries single-run intent (D11): the scope seeds once per mount and
  // the run auto-expands through the normal lazy-fetch path. NOTHING is
  // auto-plotted — a run can hold hundreds of channels and plotting stays
  // the deliberate select-vs-add action. Unknown id → ignored silently (the
  // tree can only show runs the list knows). A snapshot code carries its own
  // run context (the seed unions the captured channels' runs into scope),
  // so the entry never applies on the snapshot route.
  const [searchParams] = useSearchParams();
  const runHintDoneRef = useRef(false);
  useEffect(() => {
    if (code !== undefined || runHintDoneRef.current) return;
    const runId = searchParams.get('run');
    if (runId === null) {
      runHintDoneRef.current = true;
      return;
    }
    // Wait for the runs list to settle before matching the entry.
    if (runsState.fetching && !runsState.data) return;
    runHintDoneRef.current = true;
    if (!runs.some((r) => r.id === runId)) return;
    setScopedRunIds((prev) => (prev.includes(runId) ? prev : [runId, ...prev]));
    // Expand through the normal lazy-fetch path (toggleExpand's guards keep
    // it from double-fetching); a run the user already expanded stays as is.
    if (!expanded[`run:${runId}`]) {
      toggleExpand({ kind: 'run', runId, path: '' });
    }
  }, [code, searchParams, runsState, runs, expanded, toggleExpand]);

  const addChannels = useCallback(
    (channels: PlotChannel[]) => {
      // Idempotent per channel, and deduped within the batch (a dragged set
      // may repeat ids that are already plotted).
      const fresh: PlotChannel[] = [];
      for (const c of channels) {
        if (plotChannels.some((p) => p.id === c.id)) continue;
        if (fresh.some((f) => f.id === c.id)) continue;
        fresh.push(c);
      }
      if (fresh.length === 0) return;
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
      const next = [...plotChannels, ...fresh];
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
        successMessage:
          fresh.length === 1
            ? `Added ${fresh[0].name} to plot`
            : `Added ${fresh.length} channels to plot`,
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

  // Single-channel adds (+ button, Enter on a row): the same commit path.
  const addChannel = useCallback(
    (channel: PlotChannel) => addChannels([channel]),
    [addChannels],
  );

  const removeChannel = useCallback(
    (id: string) => {
      // One plot operation at a time (round 2, R2-1; CR-2-2 extends the
      // window): see addChannel. The guard stays even though removal no
      // longer queries — an add/seed in flight commits a plotChannels array
      // computed BEFORE this removal, so committing here too would let the
      // later commit resurrect the removed channel.
      if (seriesStatus === 'loading' || capturing || seeding) {
        announce('Plot is updating — try again shortly');
        return;
      }
      const target = plotChannels.find((c) => c.id === id);
      if (!target) return;
      const next = plotChannels.filter((c) => c.id !== id);
      // Pure client-side removal — NO re-query. The remaining channels'
      // buckets at the queried range are exactly what the server already
      // returned: each channel's aggregation is computed independently, so
      // dropping one cannot change another's data, and the queried range is
      // untouched. The old path re-queried the survivors (a full round
      // trip — ~0.5s+ measured against the bench server) while the removed
      // channel's line lingered on the graph until the response landed
      // (Mark, demo: "why is there a delay when removing a channel?
      // shouldn't that be almost instant?"). It is now: chips AND series
      // filter in the same commit. With no query there is no failure path —
      // the optimistic-remove/rollback dance (R-4) is moot.
      setPlotChannels(next);
      // A user operation: the seeded frozen zoom must not ride the graph
      // recreation (see addChannel).
      setSeededZoom(null);
      // Announce on EVERY path — the last-channel branch below returns
      // early, and a silent removal is exactly the feedback gap removal's
      // instantaneity would otherwise open.
      announce(`Removed ${target.name} from plot`);
      if (next.length === 0) {
        // Last channel: nothing left to show.
        setQueriedRange(null);
        setSeries(null);
        setSeriesStatus('idle');
        setSeriesError(null);
        return;
      }
      setSeries((prev) =>
        (prev ?? []).filter((s) => s.channel.id !== id),
      );
      // A stale error from a failed re-query no longer describes anything
      // visible — the chart on screen is a subset of the last successful
      // one, so clear it with the removal.
      if (seriesStatus === 'error') {
        setSeriesStatus('ok');
        setSeriesError(null);
      }
    },
    [plotChannels, seriesStatus, capturing, seeding, announce],
  );

  // --- Run removal from scope (D11 amendment + Mark's 2026-12-08 ask) --------
  // Removing a run from scope (the row's × / Delete key) ALSO drops that
  // run's plotted channels: a run leaving the explore tree while its series
  // stay on the graph was the inconsistency Mark flagged post-demo. Losing
  // plotted data silently is worse than asking, so a run WITH plotted
  // channels confirms first — the dialog lists exactly what will be lost —
  // and a run with none removes straight away (nothing to lose). The run's
  // fetch guards, expansion keys and streams/channels cache stay put either
  // way, so re-adding it restores its view instantly without refetching.
  const [scopeRemoval, setScopeRemoval] = useState<{
    runId: string;
    runName: string;
    channels: PlotChannel[];
    /** snapshotGenRef at dialog-open — CR-5-3's staleness guard. */
    gen: number;
  } | null>(null);
  // The page behind the confirm dialog goes inert (native-modal semantics).
  useInertBackground(scopeRemoval !== null);
  // CR-5-2: focus restoration after a removal — the tree pane's filter
  // input is the stable neighbor (mounted while any run is scoped); the
  // ref rides into ChannelTree so both removal paths can reach it.
  const filterInputRef = useRef<HTMLInputElement>(null);
  // Set by confirmScopeRemoval so the dialog's onCloseAutoFocus can tell a
  // confirm (trigger unmounted — restore focus here) from a cancel (trigger
  // still mounted — Radix's own restore is correct).
  const removalConfirmedRef = useRef(false);

  const applyRunRemoval = useCallback((runId: string) => {
    setScopedRunIds((prev) =>
      prev.includes(runId) ? prev.filter((id) => id !== runId) : prev,
    );
    // CR-5-1: clear BOTH selection kinds that belong to the removed run —
    // a surviving channel selection left the inspector offering "Add to
    // plot" for a channel whose run just left the tree, re-creating the
    // run/plot split this removal exists to eliminate.
    setSelection((sel) =>
      sel?.kind === 'run' && sel.id === runId
        ? null
        : sel?.kind === 'channel' && sel.channel.runId === runId
          ? null
          : sel,
    );
  }, []);

  const removeRunFromScope = useCallback(
    (runId: string) => {
      const plotted = plotChannels.filter((c) => c.runId === runId);
      if (plotted.length === 0) {
        applyRunRemoval(runId);
        return;
      }
      // Dropping channels is a plot operation: the same busy window as
      // add/remove/seed — an in-flight commit would carry a plotChannels
      // array computed before this removal (the CR-2-2 window).
      if (seriesStatus === 'loading' || capturing || seeding) {
        announce('Plot is updating — try again shortly');
        return;
      }
      setScopeRemoval({
        runId,
        runName: plotted[0].runName,
        channels: plotted,
        gen: snapshotGenRef.current,
      });
    },
    [plotChannels, seriesStatus, capturing, seeding, announce, applyRunRemoval],
  );

  const confirmScopeRemoval = useCallback(() => {
    const removal = scopeRemoval;
    if (!removal) return;
    // CR-5-3: the dialog survives browser Back/Forward (inert does not
    // block history, and Explore renders the same component for /explore
    // and /explore/snapshot/:code) — a seed landing underneath it means
    // the enumerated channels no longer describe the plot. Drop the
    // confirm instead of filtering a state the user never saw (CR-2-1's
    // generation pattern).
    if (snapshotGenRef.current !== removal.gen) {
      setScopeRemoval(null);
      announce('The explore view changed — nothing was removed');
      return;
    }
    // The busy window was checked at dialog-open; re-check at confirm —
    // an add/zoom-reload can land while the dialog is open, and the
    // removal IS a plot operation (Amendment 2 reuses the busy window).
    if (seriesStatus === 'loading' || capturing || seeding) {
      announce('Plot is updating — try again shortly');
      return;
    }
    removalConfirmedRef.current = true;
    applyRunRemoval(removal.runId);
    // The same client-side drop removeChannel does, batched over the run's
    // channels: chips AND series filter in one commit, no re-query (the
    // survivors' buckets at the queried range are exactly what the server
    // already returned — each channel aggregates independently).
    const removedIds = new Set(removal.channels.map((c) => c.id));
    const next = plotChannels.filter((c) => c.runId !== removal.runId);
    setPlotChannels(next);
    // A user operation: the seeded frozen zoom must not ride the recreation.
    setSeededZoom(null);
    if (next.length === 0) {
      // Last channel: nothing left to show.
      setQueriedRange(null);
      setSeries(null);
      setSeriesStatus('idle');
      setSeriesError(null);
    } else {
      setSeries((prev) =>
        (prev ?? []).filter((s) => !removedIds.has(s.channel.id)),
      );
      // A stale error no longer describes anything visible — the chart on
      // screen is a subset of the last successful one (removeChannel's rule).
      if (seriesStatus === 'error') {
        setSeriesStatus('ok');
        setSeriesError(null);
      }
    }
    setScopeRemoval(null);
    announce(
      `Removed ${removal.runName} from explore; ${removal.channels.length} plotted ` +
        `${removal.channels.length === 1 ? 'channel' : 'channels'} removed from the plot`,
    );
  }, [
    scopeRemoval,
    applyRunRemoval,
    plotChannels,
    seriesStatus,
    capturing,
    seeding,
    announce,
  ]);

  // CR-5-2: removing a run unmounts its row — and with it the × button or
  // tree row that held focus — and the browser ejects focus to <body> (jsdom
  // may leave it on the detached node; both count as "ejected"). The confirm
  // path restores focus via the dialog's onCloseAutoFocus; this covers the
  // instant path (nothing plotted) and the Delete-key path: when a run left
  // scope AND focus was ejected, land on the tree pane's stable control
  // instead of making the user Tab back through the Nav.
  const prevScopedIdsRef = useRef<string[] | null>(null);
  useEffect(() => {
    const prev = prevScopedIdsRef.current;
    prevScopedIdsRef.current = scopedRuns.map((r) => r.id);
    if (!prev) return;
    const gone = prev.some((id) => !scopedRuns.some((r) => r.id === id));
    if (!gone) return;
    const ae = document.activeElement;
    if (ae === null || ae === document.body || !document.body.contains(ae)) {
      filterInputRef.current?.focus();
    }
  }, [scopedRuns]);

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
    const range: Range = plotQueryRange(visible[0], visible[1]);
    const prevRange = queriedRange;
    // The range commit moves into the success path (the add/remove
    // onCommit/onFailure pattern — plot-link's adjacent-wart fix): a failed
    // zoom re-query must not advance the committed range over stale data.
    // Capture freezes the (channels, range, buckets) triple and the seeded
    // session's first query uses exactly it, so the committed state has to
    // be consistent.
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

  // Map-zoom (plot-resolution amendment A1): the plot reports the settled
  // visible window after a zoom gesture goes quiet; when that window
  // resolves to a materially different bucket width than the committed
  // query, re-query at it — deeper shows the resolution the pixels could
  // always carry, wider shows the data the window now covers. The old
  // series stays on screen until the new one lands (loadSeries commits only
  // on success), so a zoom never blanks the plot. A 2% deadband keeps
  // accidental notches and sub-pixel resizes from burning queries.
  const handleZoomSettle = useCallback(
    (range: [number, number]) => {
      if (plotChannels.length === 0 || !queriedRange) return;
      // One plot operation at a time (the reloadAtRange rule): a settle
      // during an in-flight load, capture or seed is skipped, not queued —
      // the next gesture reports again.
      if (seriesStatus === 'loading' || capturing || seeding) return;
      const width = plotRef.current?.getPlotWidth();
      if (!width) return;
      const [fromMs, toMs] = range;
      const visibleSpan = toMs - fromMs;
      const queriedSpan =
        ((parseEpochUs(queriedRange.to) ?? 0) -
          (parseEpochUs(queriedRange.from) ?? 0)) /
        1000;
      if (visibleSpan <= 0 || queriedSpan <= 0) return;
      const currentWidth = queriedSpan / queriedBuckets;
      // The required width is floor-aware: a query at this window runs at
      // min(pixel width, span/finestInterval) buckets — the density floor
      // loadSeries applies — so its effective width never beats the sample
      // interval. Comparing the raw pixel width would re-query a saturated
      // plot on every gesture for resolution the data cannot carry (empty
      // buckets, not detail).
      const finest = finestSampleIntervalMs(plotChannels);
      const pixelWidth = visibleSpan / width;
      const requiredWidth =
        finest !== null ? Math.max(pixelWidth, finest) : pixelWidth;
      // Two triggers: the visible window resolves to a finer bucket width
      // than the committed query (deeper shows resolution the pixels could
      // always carry), OR it escapes the queried range entirely (wider
      // shows data the committed window does not cover). A pure zoom-out
      // INSIDE the queried range keeps its coarse buckets — the data's
      // envelope is already on screen; refetching at finer buckets would
      // buy nothing. The deadband keeps accidental notches and sub-pixel
      // resizes from burning queries.
      const escapes =
        fromMs < (parseEpochUs(queriedRange.from) ?? 0) / 1000 ||
        toMs > (parseEpochUs(queriedRange.to) ?? 0) / 1000;
      const deeper = 1 - requiredWidth / currentWidth > 0.02;
      if (!escapes && !deeper) return;
      const next: Range = plotQueryRange(fromMs, toMs);
      const gen = snapshotGenRef.current;
      void loadSeries(plotChannels, next, {
        gen,
        isStale: () => snapshotGenRef.current !== gen,
        onCommit: () => {
          setQueriedRange(next);
          setSeededZoom(null);
        },
      });
    },
    [
      plotChannels,
      queriedRange,
      queriedBuckets,
      seriesStatus,
      capturing,
      seeding,
      loadSeries,
    ],
  );

  // "Reset zoom" returns to the FULL-RUN overview (amendment A1): the lens
  // snaps to the union of the channels' bounds and the query refetches at
  // that range, so lens and data agree once the background load lands. A
  // session already querying the full run gets the lens reset only.
  const resetToOverview = useCallback(() => {
    plotRef.current?.resetZoom();
    if (plotChannels.length === 0) return;
    const full = fullRunBounds(plotChannels);
    if (!full) return;
    if (
      queriedRange &&
      Math.abs((parseEpochUs(queriedRange.from) ?? 0) / 1000 - full[0]) <= 1 &&
      Math.abs((parseEpochUs(queriedRange.to) ?? 0) / 1000 - full[1]) <= 1
    ) {
      return;
    }
    // One plot operation at a time, as everywhere else: during a load,
    // capture or seed the lens resets and the refetch waits for the next
    // click.
    if (seriesStatus === 'loading' || capturing || seeding) return;
    const next: Range = plotQueryRange(full[0], full[1]);
    const gen = snapshotGenRef.current;
    void loadSeries(plotChannels, next, {
      gen,
      isStale: () => snapshotGenRef.current !== gen,
      onCommit: () => {
        setQueriedRange(next);
        setSeededZoom(null);
      },
    });
  }, [
    plotChannels,
    queriedRange,
    seriesStatus,
    capturing,
    seeding,
    loadSeries,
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
      // The zoom window rides the same minimum-span clamp as a query
      // range: a lens deeper than the storage floor would otherwise
      // capture as a zero-width window.
      const zr =
        zoom && Number.isFinite(zoom[0]) && Number.isFinite(zoom[1])
          ? plotQueryRange(zoom[0], zoom[1])
          : null;
      const input = {
        channelIds: plotChannels.map((c) => c.id),
        from: queriedRange.from,
        to: queriedRange.to,
        buckets: queriedBuckets,
        ...(zr ? { zoomFrom: zr.from, zoomTo: zr.to } : {}),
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
    (channels: PlotChannel[], event: React.PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault(); // no text selection / native drag artifacts
      const startX = event.clientX;
      const startY = event.clientY;
      const pointerId = event.pointerId;
      let active = false;

      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        if (!active) {
          // 4px threshold: a plain click on a row must not start a drag.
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
          addChannels(channels);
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
      // Best-effort capture: synthetic/untrusted pointer events (tests, some
      // assistive tooling) may have no active pointer to capture, and the
      // window listeners carry the gesture regardless.
      try {
        event.currentTarget.setPointerCapture?.(pointerId);
      } catch {
        // capture is an optimization, not a requirement
      }
    },
    [addChannels],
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
  // `values` stays the AVG centerline (Fork A — the envelope is the additive
  // valuesMin/valuesMax arrays), and an empty bucket nulls ALL of them
  // together, so the gap check is unchanged by the envelope
  // (plot-resolution D3/D5).
  const hasData = useMemo(
    () => (series ?? []).some((s) => s.values.some((v) => v !== null)),
    [series],
  );

  return (
    <div className="flex h-dvh flex-col">
      <Nav />
      {/* flex-1 + min-h-0 instead of a calc() against the nav's height: the
          nav is h-11 PLUS its 1px border, and the magic calc drifted 1px
          past the viewport (a permanent page scrollbar). The column
          measures the nav for real. */}
      <main className="flex min-h-0 w-full flex-1">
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
              runs={scopedRuns}
              filterInputRef={filterInputRef}
              filter={filter}
              onFilterChange={setFilter}
              expanded={expanded}
              streamsByRun={streamsByRun}
              channelsByStream={channelsByStream}
              selection={selection}
              plottedChannelIds={plottedIds}
              onSelect={setSelection}
              onToggleExpand={toggleExpand}
              onAddToPlot={addChannel}
              onDragStart={startDrag}
              onAddRun={() => setRunDialogOpen(true)}
              onRemoveRun={removeRunFromScope}
              emptyNotice={
                scopedRuns.length === 0
                  ? 'No runs in scope — use + to add one.'
                  : undefined
              }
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
              onClick={resetToOverview}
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

          {/* The info header (channels · queried range · bucket count) is
              gone at Mark's request: the chips carry the names, the hover
              readout carries the timestamp and values, the axes carry the
              range, and the capture mutation carries the frozen triple. */}
          <figure className="m-0 flex min-h-0 flex-1 flex-col">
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
                    onZoomSettle={handleZoomSettle}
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

      {/* Run selector (D11): the tree's "+" opens it; committing grows the
          scope (a duplicate id is a no-op — the dialog shows scoped runs as
          Added, so it shouldn't happen, but the union keeps it harmless). */}
      <RunSelectorDialog
        open={runDialogOpen}
        onOpenChange={setRunDialogOpen}
        runs={runOptions}
        scopedRunIds={scopedRunIds}
        loadDetails={loadRunDetails}
        onAdd={(ids) =>
          setScopedRunIds((prev) => {
            const missing = ids.filter((id) => !prev.includes(id));
            return missing.length === 0 ? prev : [...prev, ...missing];
          })
        }
      />

      {/* The confirm that drops the run's plotted channels (Mark,
          2026-12-08): the list IS the disclosure — exactly what the plot
          loses, named, before anything is dropped. */}
      <Dialog
        open={scopeRemoval !== null}
        onOpenChange={(open) => {
          if (!open) setScopeRemoval(null);
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onInteractOutside={(e) => e.preventDefault()}
          onCloseAutoFocus={(event) => {
            // CR-5-2: cancel → Radix returns focus to the × trigger, which
            // is still mounted (nothing was removed) — correct, leave it.
            // Confirm → the trigger unmounted with the row and Radix would
            // drop focus on <body>; land it on the tree pane's filter input
            // (if the scope went empty the input is gone too, and there is
            // nothing to land on — the announcement already fired).
            if (!removalConfirmedRef.current) return;
            removalConfirmedRef.current = false;
            event.preventDefault();
            filterInputRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle asChild>
              <h2 className="font-heading text-sm font-medium">
                Remove {scopeRemoval?.runName} from explore?
              </h2>
            </DialogTitle>
            <DialogDescription>
              Removing the run also removes{' '}
              {scopeRemoval?.channels.length} plotted{' '}
              {scopeRemoval?.channels.length === 1
                ? 'channel'
                : 'channels'}{' '}
              from the plot.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-40 space-y-1 overflow-y-auto pr-1 text-sm">
            {scopeRemoval?.channels.map((c) => (
              <li key={c.id}>
                {c.name}
                {c.unit ? ` (${c.unit})` : ''}
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScopeRemoval(null)}>
              Cancel
            </Button>
            <Button onClick={confirmScopeRemoval}>
              Remove run and channels
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default Explore;
