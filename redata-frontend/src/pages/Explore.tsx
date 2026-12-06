import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from 'urql';
import { useNavigate, useParams, useSearchParams } from 'react-router';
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
  renamePlotSnapshotDocument,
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
import { ExploreInspector, InspectorRail } from '@/components/ExploreInspector';
import { SnapshotStrip } from '@/components/SnapshotStrip';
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
  const plotRef = useRef<TimeseriesPlotHandle>(null);
  const plotPanelRef = useRef<HTMLElement>(null);
  const navigate = useNavigate();

  // --- Snapshot mode (plot-link, D4/D5) ----------------------------------------
  // The route carries the frozen definition's short code (`/explore/snapshot/
  // :code`); bare /explore has none. The outcome is keyed by code so Back/
  // Forward between routes shows the stored result, not a refetch.
  const { code } = useParams<{ code: string }>();
  const [snapshotOutcome, setSnapshotOutcome] = useState<{
    code: string;
    outcome: SnapshotOutcome;
  } | null>(null);
  // Rename/capture-adjacent action failure (callout on the plot pane).
  const [actionError, setActionError] = useState<string | null>(null);
  // One lookup per code (same ref-guard idiom as the channel lazy-fetch).
  const snapshotFetchedRef = useRef<Set<string>>(new Set());
  const snapshot: SnapshotOutcome | null =
    code === undefined
      ? null
      : snapshotOutcome?.code === code
        ? snapshotOutcome.outcome
        : { kind: 'loading' };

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
      },
    ) => {
      const buckets = opts?.buckets ?? DEFAULT_BUCKETS;
      setSeriesStatus('loading');
      setSeriesError(null);
      try {
        const data = await fetchSeries(channels, range, buckets);
        setSeries(data);
        setSeriesStatus('ok');
        // The committed (channels, range, buckets) triple stays consistent:
        // buckets move with the successful load, like the range commit.
        setQueriedBuckets(buckets);
        opts?.onCommit?.();
        if (opts?.successMessage) announce(opts.successMessage);
      } catch (err) {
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

  // Seed a snapshot-seeded session: one imperative lookup per code, then the
  // normal load-and-commit path with the FROZEN parameters (D2/D4 — the open
  // re-queries through the exact series path, error semantics included).
  // Optimistic commit with rollback, the removeChannel pattern: leaving a
  // failed seed committed would strand channels the user cannot remove (no
  // chips derive from a series that never loaded), and a dead end is exactly
  // what the not-found/failure states must never become.
  //
  // No cancellation on cleanup (the toggleExpand precedent): StrictMode's
  // double-effect must not cancel the one lookup the ref guard allows — the
  // ref makes re-runs no-ops, and a setState after a real unmount is a no-op.
  useEffect(() => {
    if (code === undefined || snapshotFetchedRef.current.has(code)) return;
    snapshotFetchedRef.current.add(code);
    const prevChannels = plotChannels;
    const prevRange = queriedRange;
    void client
      .query(plotSnapshotQuery, { code })
      .toPromise()
      .then((result) => {
        if (result.error) {
          setSnapshotOutcome({
            code,
            outcome: { kind: 'error', message: result.error.message },
          });
          return;
        }
        const snap = result.data?.plotSnapshot;
        if (!snap) {
          // Unknown code: "Snapshot not found — exploring live data"; the
          // session is a normal, fully usable Explore.
          setSnapshotOutcome({ code, outcome: { kind: 'not-found' } });
          return;
        }
        setSnapshotOutcome({
          code,
          outcome: { kind: 'found', snapshot: snap },
        });
        const channels = toPlotChannels(snap.channels);
        const range: Range = { from: snap.from, to: snap.to };
        setPlotChannels(channels);
        setQueriedRange(range);
        void loadSeries(channels, range, {
          buckets: snap.buckets,
          onFailure: () => {
            // The loud-failure path (a frozen channel's run was deleted):
            // the series callout names the problem; the strip stays and the
            // workspace returns to a normal, empty Explore.
            setPlotChannels(prevChannels);
            setQueriedRange(prevRange);
          },
        });
      });
    // The ref guard makes re-runs no-ops; the plot-state deps keep the
    // rollback closure honest (and exhaustive-deps happy).
  }, [code, loadSeries, plotChannels, queriedRange]);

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

  // Rename is the snapshot's single mutable field (D7). The mutation's null
  // result is an unknown code (run-not-found convention), not an error.
  const renameSnapshot = useCallback(
    async (name: string) => {
      if (code === undefined) return;
      setActionError(null);
      try {
        const result = await client
          .mutation(renamePlotSnapshotDocument, { code, name })
          .toPromise();
        if (result.error) throw new Error(result.error.message);
        const renamed = result.data?.renamePlotSnapshot;
        if (!renamed) {
          const message = 'Snapshot not found';
          setActionError(message);
          announce(message);
          return;
        }
        setSnapshotOutcome((prev) =>
          prev && prev.code === code && prev.outcome.kind === 'found'
            ? {
                code,
                outcome: {
                  kind: 'found',
                  snapshot: {
                    ...prev.outcome.snapshot,
                    name: renamed.name,
                  },
                },
              }
            : prev,
        );
        announce(`Snapshot renamed to ${renamed.name ?? 'unnamed'}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setActionError(message);
        announce(message);
      }
    },
    [code, announce],
  );

  const addChannel = useCallback(
    (channel: PlotChannel) => {
      if (plotChannels.some((c) => c.id === channel.id)) return; // idempotent
      // One plot operation at a time (round 2, R2-1's race class): a query
      // in flight owns the plot state — concurrent adds/removes would
      // commit or roll back over each other's work. The loading spinner is
      // the visual feedback; the announcement covers assistive tech.
      if (seriesStatus === 'loading') {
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
      void loadSeries(next, range, {
        successMessage: `Added ${channel.name} to plot`,
        onCommit: () => {
          setPlotChannels(next);
          setQueriedRange(range);
        },
      });
    },
    [plotChannels, queriedRange, loadSeries, seriesStatus, announce],
  );

  const removeChannel = useCallback(
    (id: string) => {
      // One plot operation at a time (round 2, R2-1): see addChannel.
      if (seriesStatus === 'loading') {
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
      setPlotChannels(next);
      setQueriedRange(range);
      void loadSeries(next, range, {
        successMessage: `Removed ${target.name} from plot`,
        onFailure: () => {
          setPlotChannels(prevChannels);
          setQueriedRange(prevRange);
        },
      });
    },
    [plotChannels, queriedRange, loadSeries, seriesStatus, announce],
  );

  const reloadAtRange = useCallback(() => {
    const visible = plotRef.current?.getVisibleXRange();
    if (!visible || plotChannels.length === 0) return;
    // One plot operation at a time (round 2, R2-1): a zoom re-query must
    // not interleave with an in-flight add/remove.
    if (seriesStatus === 'loading') {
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
    void loadSeries(plotChannels, range, {
      successMessage: 'Plot re-queried at the current range',
      onCommit: () => setQueriedRange(range),
      onFailure: () => setQueriedRange(prevRange),
    });
  }, [plotChannels, queriedRange, loadSeries, seriesStatus, announce]);

  // --- Snapshot capture (plot-link, D7 one-click) ------------------------------
  // Enabled only on a settled, non-empty plot — the one-plot-operation-at-a-
  // time rule (busy = disabled) extends to capture. One click freezes the
  // (channels, range, buckets) triple under a fresh short code, copies the
  // link (best-effort — the click gesture satisfies the browser's
  // user-activation requirement), and navigates to it; failure is a callout
  // with nothing stored, and the same click retries.
  const capturePlot = useCallback(async () => {
    if (
      capturing ||
      plotChannels.length === 0 ||
      seriesStatus !== 'ok' ||
      !queriedRange
    ) {
      return;
    }
    setCapturing(true);
    setCaptureError(null);
    try {
      const result = await client
        .mutation(createPlotSnapshotDocument, {
          input: {
            channelIds: plotChannels.map((c) => c.id),
            from: queriedRange.from,
            to: queriedRange.to,
            buckets: queriedBuckets,
          },
        })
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
        // provenance strip's Copy-link field is the fallback.
      }
      announce(
        copied
          ? 'Snapshot created — link copied'
          : 'Snapshot created — copy the link from the snapshot strip',
      );
      // Push: Back returns to the live session (plot state is ephemeral by
      // design under the snapshot-only model).
      navigate(`/explore/snapshot/${code}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCaptureError(message);
      announce(message);
    } finally {
      setCapturing(false);
    }
  }, [
    capturing,
    plotChannels,
    seriesStatus,
    queriedRange,
    queriedBuckets,
    announce,
    navigate,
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
              disabled={plotChannels.length === 0 || seriesStatus === 'loading'}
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
            <Button
              variant="outline"
              size="sm"
              onClick={() => void capturePlot()}
              disabled={
                capturing || plotChannels.length === 0 || seriesStatus !== 'ok'
              }
            >
              {capturing ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <CameraIcon aria-hidden="true" data-icon="inline-start" />
              )}
              Snapshot
            </Button>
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
          {actionError && (
            <Alert variant="destructive" className="mx-2 mt-2 shrink-0">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription>{actionError}</AlertDescription>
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
          {snapshot?.kind === 'found' && (
            <SnapshotStrip
              snapshot={snapshot.snapshot}
              onRename={renameSnapshot}
              announce={announce}
            />
          )}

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
                      R2-1). The chip stays visible (the chart is kept
                      during a re-query) but cannot be removed mid-query —
                      disabled also keeps it out of the tab order, so
                      keyboard activation can't race either. */}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${chip.label} from plot`}
                    onClick={() => removeChannel(chip.id)}
                    disabled={seriesStatus === 'loading'}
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
