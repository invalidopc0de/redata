import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from 'urql';
import { useParams, useSearchParams } from 'react-router';
import {
  ArrowClockwiseIcon,
  ArrowsOutIcon,
  CameraIcon,
  FlagIcon,
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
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
  annotationsQuery,
  runReviewOffensesQuery,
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
  toPlotChannels,
  type PlotChannel,
  type Range,
  type Snapshot,
} from '@/api/timeseries';
import type { Tag } from '@/api/tags';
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
import { TagFormDialog } from '@/components/TagFormDialog';
import { TagDeleteDialog } from '@/components/TagDeleteDialog';
import {
  RunSelectorDialog,
  type RunDetails,
  type RunOption,
} from '@/components/RunSelectorDialog';
import { Splitter } from '@/components/Splitter';
import { usePersistedWidth } from '@/lib/usePersistedWidth';
import { jumpedWindow } from '@/lib/brush';
import { zoomedWindow } from '@/lib/zoom';
import RowStack from '@/components/RowStack';
import type { OffenseMark } from '@/components/OffenseMarks';
import {
  POINT_JUMP_WINDOW_MS,
  mergeReviewOffenses,
  offenseSpanKey,
  type OffenseSpanView,
} from '@/api/offenses';
import {
  ROW_CHANNEL_CAP,
  flattenRows,
  moveChannelToRow,
  newRow,
  removeChannelFromRows,
  reorderRows,
  rowOfChannel,
  type Row,
  type RowData,
} from '@/components/rowModel';
import { type TimeseriesPlotHandle } from '@/components/TimeseriesPlot';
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

/** The per-code result of the snapshot lookup (plot-link seeding). */
type SnapshotOutcome =
  | { kind: 'loading' }
  | { kind: 'found'; snapshot: Snapshot }
  /** Unknown or malformed code — the session continues as a normal Explore. */
  | { kind: 'not-found' }
  | { kind: 'error'; message: string };

/**
 * The busy guard's message: an add/remove/retry landed while a query,
 * capture, or seed owned the plot state. It rides the plot-notice surface
 * (visible + announced); the hint is only meaningful WHILE the plot is busy,
 * so it clears when the busy window closes (see the effect in the component).
 */
const PLOT_BUSY_NOTICE = 'Plot is updating — try again shortly';

// The session key the jump's provenance line dismisses itself under
// (amendment A2's D2): dismissal survives a reload inside the session,
// and a NEW jump (a different check) re-arms the line.
const JUMP_PROVENANCE_KEY = 'redata:explore-jump-provenance';

// The inspector's Offenses section view state (amendment A3): the cleared
// span keys (per run, per check) and the show/hide-all toggle. Both live in
// sessionStorage — the provenance-dismissal idiom — so a remount or a reload
// inside the session cannot resurrect a cleared span, and neither crosses
// into a new session. Clearing is a VIEW decision only: it hides the band,
// it never touches the recorded check (a review is history; the offense
// stays). Both maps are keyed by run id under one sessionStorage key each.
const OFFENSES_CLEARED_KEY = 'redata:explore-offenses-cleared';
const OFFENSES_BANDS_HIDDEN_KEY = 'redata:explore-offense-bands-hidden';

/** Read a { [runId]: value } map out of sessionStorage; a malformed or
 * absent payload reads as empty (the view degrades to its default). */
function readRunMap(key: string): Record<string, unknown> {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeRunMap(key: string, runId: string, value: unknown): void {
  try {
    const map = readRunMap(key);
    map[runId] = value;
    window.sessionStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Storage unavailable or full: the view state lives in memory for this
    // mount alone. The recorded check is untouched either way.
  }
}

function loadClearedSpans(runId: string): Set<string> {
  const list = readRunMap(OFFENSES_CLEARED_KEY)[runId];
  return Array.isArray(list) ? new Set(list as string[]) : new Set();
}

function saveClearedSpans(runId: string, keys: ReadonlySet<string>): void {
  writeRunMap(OFFENSES_CLEARED_KEY, runId, [...keys]);
}

function loadBandsHidden(runId: string): boolean {
  return readRunMap(OFFENSES_BANDS_HIDDEN_KEY)[runId] === true;
}

function saveBandsHidden(runId: string, hidden: boolean): void {
  writeRunMap(OFFENSES_BANDS_HIDDEN_KEY, runId, hidden);
}

/** A stable empty cleared-set identity (the memo deps stay put when no
 * span is cleared — a fresh `new Set()` each render would recompute them). */
const NO_OFFENSES_CLEARED: ReadonlySet<string> = new Set();

/** The anchor instant as epoch ms: parseEpochUs keeps the stored
 * fraction's microseconds; the jump's window works in milliseconds. */
function anchorMs(iso: string): number {
  return Math.round((parseEpochUs(iso) ?? 0) / 1000);
}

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

/** Keep only the per-row state for rows that survive a stack change. */
function pruneRowsData(
  prev: Record<string, RowData>,
  survivors: Row[],
): Record<string, RowData> {
  const kept: Record<string, RowData> = {};
  for (const row of survivors) {
    if (prev[row.id]) kept[row.id] = prev[row.id];
  }
  return kept;
}

/**
 * Content equality for the feeds' report-up dedupe: the same tags in the
 * same order (the server's order is canonical — start, then name). A
 * repeated report with an unchanged list must be a no-op, or the feed's
 * effect would loop on a fresh array identity.
 */
function sameTagList(a: Tag[], b: Tag[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.start !== y.start ||
      x.end !== y.end ||
      x.channelId !== y.channelId ||
      x.updatedAt !== y.updatedAt ||
      x.metadata.length !== y.metadata.length ||
      x.metadata.some(
        (kv, j) => kv.key !== y.metadata[j].key || kv.value !== y.metadata[j].value,
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The edit form's picker channels (design D6): the row that carries the
 * tag's channel first, else a row of the tag's run. The tag's own channel
 * joins the list when no offered row carries it — the link is immutable
 * after placement (the update mutation carries name and metadata only,
 * D2), so the form shows the picker disabled and the current link must
 * stay visible even when no plotted row knows it.
 */
function tagChannelsForEdit(
  tag: Tag,
  rows: Row[],
  channelsById: Record<string, PlotChannel>,
): { id: string; name: string }[] {
  const rowChannels = (row: Row): PlotChannel[] =>
    row.channelIds
      .map((id) => channelsById[id])
      .filter((c): c is PlotChannel => c !== undefined);
  let fallback: PlotChannel[] = [];
  for (const row of rows) {
    const chans = rowChannels(row);
    if (
      tag.channelId !== null &&
      chans.some((c) => c.id === tag.channelId)
    ) {
      return withTagChannel(tag, chans, channelsById);
    }
    if (fallback.length === 0 && chans.some((c) => c.runId === tag.runId)) {
      fallback = chans;
    }
  }
  return withTagChannel(tag, fallback, channelsById);
}

function withTagChannel(
  tag: Tag,
  chans: PlotChannel[],
  channelsById: Record<string, PlotChannel>,
): { id: string; name: string }[] {
  const out = chans.map((c) => ({ id: c.id, name: c.name }));
  if (tag.channelId !== null && !out.some((c) => c.id === tag.channelId)) {
    const known = channelsById[tag.channelId];
    out.push({ id: tag.channelId, name: known?.name ?? tag.channelId });
  }
  return out;
}

/**
 * One run's tag feed (annotations design D2): a single annotations
 * subscription reported up to Explore's tags-by-run map. The app runs
 * without a cache exchange (the client's comment is the reason), so every
 * surface that needs a run's tags shares THIS subscription instead of
 * opening its own — Explore renders one feed per run that needs tags
 * (the plotted runs plus the inspected run), and mutations refresh them
 * through the revision counter (the refreshSignal idiom). Paused in
 * snapshot replay: the frozen set replaces the live table entirely
 * (REQ-ann.snapshot — a seeded session NEVER queries live tags).
 */
function RunTagFeed({
  runId,
  paused,
  revision,
  onTags,
  onError,
}: {
  runId: string;
  paused: boolean;
  revision: number;
  onTags: (runId: string, tags: Tag[]) => void;
  /** The feed's failure surfaced up (CR-ann-3): a failed feed must not
   *  read as an empty tag set — the parent carries it to the notice
   *  idiom (visible AND announced). */
  onError: (message: string) => void;
}) {
  const [state, refetch] = useQuery({
    query: annotationsQuery,
    variables: { runId },
    pause: paused,
  });
  const tags = state.data?.annotations ?? null;

  // The report-up: the parent's setter dedupes by content, so a repeated
  // report with an unchanged list is a no-op — no state churn, no loop.
  const onTagsRef = useRef(onTags);
  onTagsRef.current = onTags;
  useEffect(() => {
    if (tags !== null) onTagsRef.current(runId, tags);
  }, [runId, tags]);

  // The failure report (CR-ann-3): once per failure — the ref dedupes the
  // repeated error renders one failure makes, and a success clears it so a
  // LATER failure of the same message announces again.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const announcedErrorRef = useRef<string | null>(null);
  useEffect(() => {
    const message = state.error?.message;
    if (message === undefined) {
      announcedErrorRef.current = null;
      return;
    }
    if (announcedErrorRef.current === message) return;
    announcedErrorRef.current = message;
    onErrorRef.current(message);
  }, [state.error]);

  // The mount's own fetch covers the first paint; the revision bumps
  // (a save or delete landed) refetch every feed.
  const firstRef = useRef(true);
  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    void refetch();
  }, [revision, refetch]);

  return null;
}

/**
 * Explore (`/explore`): channel tree · row stack · inspector (the approved
 * mockups). Plotting is an explicit action — drag the channel onto the
 * stack (a row is the drop surface; empty space starts a row), press
 * Enter/Space on a focused channel, or use the inspector's button;
 * selecting a node only drives the inspector (the accident guard,
 * US-ts.plot).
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

  //
  // Tree state (D7/D11)
  //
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

  //
  // Plot state (the row stack, row-plot D1)
  //
  // The stack is the source of truth: `rows` carries the channel groups in
  // stack order; `channelsById` is the registry of every channel that has
  // entered a row (it accumulates — removals drop rows, not registry
  // entries, and orphan entries never render); `rowsData` holds each row's
  // query state. The shared lens (`lensWindow`) and cursor
  // (`pointerTime`/`sourceRowId`) ride the stack per D3/D4.
  const [rows, setRows] = useState<Row[]>([]);
  const [channelsById, setChannelsById] = useState<Record<string, PlotChannel>>(
    {},
  );
  const [rowsData, setRowsData] = useState<Record<string, RowData>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // The broadcast cursor is the RAW pointer time (the dual-cursor amendment,
  // REQ-ts.row-cursor): the source row's hook reports it, and every row
  // floors it to its own latest data point for its legend + secondary cursor.
  const [pointerTime, setPointerTime] = useState<number | null>(null);
  const [sourceRowId, setSourceRowId] = useState<string | null>(null);
  // The stack's settled visible window (epoch ms) — the shared axis's lens
  // and the capture's zoom field. Null while no zoom has settled since the
  // last range commit (the axis then speaks the queried range).
  const [lensWindow, setLensWindow] = useState<[number, number] | null>(null);
  // The lens's synchronous mirror: the add path's onCommit reads the CURRENT
  // lens at commit time (a settle that broadcast during the load owns a
  // newer window), and the lens changes on settles without any dep of the
  // add callback changing — the closure would go stale (the rowsDataRef
  // pattern).
  const lensWindowRef = useRef(lensWindow);
  lensWindowRef.current = lensWindow;
  // The open-window hints for the rows THIS add created (CDR item 7): the
  // window the stack was showing when the add committed, keyed by the new
  // row ids — the new rows' plots open at the stack's view instead of the
  // queried extent, while the already-created rows keep their live windows
  // (the in-place swap preserves them). Only freshly created rows read it:
  // an existing row's hint is absent, so its creation prop never changes
  // and its plot is never disturbed. Replaced wholesale per add; cleared
  // with the plot.
  const [newRowWindows, setNewRowWindows] = useState<
    Record<string, [number, number]> | null
  >(null);
  // Counts the settles that broadcast a lens. A range commit clears the
  // lens only while its own broadcast is still the newest one: a gesture
  // that settled during the load broadcast a newer window, and that window
  // owns the lens until it commits or is replaced.
  const lensBroadcastGenRef = useRef(0);

  // The snapshot seed is the ONE plot-entry path whose channels did not
  // come from the tree, so its scope union lives HERE — called in the same
  // batch as the seed's rows commit on both seed-success paths. It used to be
  // a reactive effect on the plotted channels: since the D11 amendment made
  // scope grow AND shrink, that effect resurrected a run the user removed
  // from scope on any later plot change (CR-4-1 — removing a row, or an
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
  // A failed SEED's server message: the seed's row rolls back to empty
  // (CR-3-5 — a failed seed must never strand plot state under this URL),
  // and with the row goes its error strip, so the loud failure needs a
  // session-level surface. Any later query start or removal clears it.
  const [seedError, setSeedError] = useState<string | null>(null);
  // The plot-notice surface (TW-G1 / E2E-OBS-2): announce-only feedback (the
  // sr-only status region) leaves a sighted user seeing nothing happen when
  // the cap rejects a drop, an add fails, or the plot is busy. This callout
  // carries those messages visibly on the seedError pattern; the sr-only
  // announcements stay (visible AND announced). Lifecycle matches
  // seedError's: the next query start or removal clears it.
  const [plotNotice, setPlotNotice] = useState<string | null>(null);
  //
  // Tags (the annotations slice)
  //
  // The live tag sets by run, fed by one RunTagFeed subscription per run
  // that needs them (plotted runs + the inspected run). The app runs
  // without a cache exchange, so the feeds are the single source: the
  // marker overlays and the inspector's Tags section both render from
  // here, and mutations refresh them through tagsRevision.
  const [tagsByRun, setTagsByRun] = useState<Record<string, Tag[]>>({});
  // The snapshot's frozen tag set (annotations design D3): non-null only
  // in a seeded session, where it REPLACES the live table — the feeds
  // pause and every surface renders the frozen set. Null in a live
  // session. Seeded in the same batch as the seed's rows; cleared when
  // the plot rolls back or the session leaves snapshot mode.
  const [frozenTags, setFrozenTags] = useState<Tag[] | null>(null);
  // The annotate MODE (annotations design D4): the toolbar toggle owns
  // it — one mode for the whole stack, while the placement gestures
  // stay per-row (each row's overlay captures them while the mode is
  // on). Reset when a snapshot seeds: the freeze turns placement off,
  // and leaving the seeded session must not silently resume it.
  const [tagMode, setTagMode] = useState(false);
  // The runs the frozen set covers (annotations design D3): the captured
  // channels' runs. A seeded session's feeds stay paused, so a run OUTSIDE
  // this set has no tag feed at all — the inspector says so instead of the
  // misleading "No tags yet." (CR-ann-7). Seeded in the same batch as the
  // frozen tags; cleared with them.
  const [frozenRunIds, setFrozenRunIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Bumped after a successful tag mutation: every feed refetches (the
  // refreshSignal idiom — no cache exchange means no automatic refresh).
  const [tagsRevision, setTagsRevision] = useState(0);
  // The tag selected on the plot (a marker click): the inspector's list
  // scrolls to its entry. Set by the marker path only — the list path
  // selects AND jumps (onJumpToTag below).
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null);
  // The placement/edit form's open state (design D4/D6): null closed;
  // the payload carries the mode (editing null = create), the anchor the
  // gesture resolved, the run, and the channels the picker offers.
  const [tagForm, setTagForm] = useState<{
    editing: Tag | null;
    anchor: { startMs: number; endMs: number | null } | null;
    runId: string;
    channels: { id: string; name: string }[];
  } | null>(null);
  // The tag whose deletion is pending (the destructive confirm — D6).
  const [deleteTag, setDeleteTag] = useState<Tag | null>(null);
  // Per-row plot handles, keyed by row id. A REF, never state: the registry
  // churns on every attach/detach (a re-query's recreation swaps handles)
  // and nothing renders from it — the lens broadcast, the width read, and
  // the capture's zoom derivation read it at call time.
  const rowHandlesRef = useRef<Map<string, TimeseriesPlotHandle>>(new Map());
  // Stable for the same reason as the registry (React 19 ref callbacks:
  // the body returns nothing — a returned value would read as a cleanup
  // function).
  const registerHandle = useCallback(
    (rowId: string, handle: TimeseriesPlotHandle | null) => {
      if (handle) rowHandlesRef.current.set(rowId, handle);
      else rowHandlesRef.current.delete(rowId);
    },
    [],
  );
  const plotPanelRef = useRef<HTMLElement>(null);

  // The first measured row's width — the live queries' pixel-derived bucket
  // source (every row shares the stack's width). Null before the first
  // measurement (jsdom's zero-width container included): callers fall back
  // to DEFAULT_BUCKETS, exactly the pre-measurement behavior of the flat
  // plot.
  const measuredPlotWidth = useCallback((): number | null => {
    for (const handle of rowHandlesRef.current.values()) {
      const width = handle?.getPlotWidth();
      if (width !== null && width !== undefined) return width;
    }
    return null;
  }, []);

  // The flat plotted channel list, in row order — the run-removal dialog's
  // disclosure and the capture's channel set both read it.
  const flatChannels = useMemo(
    () =>
      flattenRows(rows)
        .map((id) => channelsById[id])
        .filter((c): c is PlotChannel => c !== undefined),
    [rows, channelsById],
  );
  // A capture carries the WHOLE flat set (one channel list — D8), but the
  // server rejects a snapshot over the series query's cap — the same 20 the
  // row cap mirrors. Rows are capped individually and unbounded in count, so
  // the flat set can pass the cap; capturing past it would fail at query
  // time, so the Snapshot control guards instead (TW-G2): disabled with the
  // reason named, re-enabling when the set shrinks.
  const overCaptureCap = flatChannels.length > ROW_CHANNEL_CAP;

  //
  // Snapshot mode (plot-link, D4/D5)
  //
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
  // seed's row load — carries the generation it started under and drops
  // when superseded (CR-2-1's late-commit race: capture → Back before the
  // lookup resolves must not write the abandoned code's state).
  const snapshotGenRef = useRef(0);
  // The generation token of the MOST RECENT row load — the loader that set
  // the rows' 'loading' statuses (CR-5-1). The bare branch compares it
  // against the current generation to tell a STRANDED 'loading' (the latest
  // loader's token was superseded by a code visit — its commit is stale and
  // will never land, so nothing else can release the status) from a LIVE
  // one (token === current: the loader is still in flight and will settle
  // the status itself — CR-3-2's no-bump-on-bare-navigation keeps a
  // code-route loader's token current across a navigation back).
  const lastLoadGenRef = useRef<number | null>(null);
  const snapshot: SnapshotOutcome | null =
    code === undefined ? null : (snapshotOutcomes[code] ?? { kind: 'loading' });
  // A seed is in flight (CR-2-2): the code has no stored outcome yet, and
  // the lookup — plus its imminent row load — will overwrite the plot
  // state, so plot operations wait it out like any other busy window.
  const seeding = code !== undefined && snapshotOutcomes[code] === undefined;
  // The plot is busy while ANY row is loading (the one-plot-operation-at-a-
  // time rule, round 2 R2-1 / CR-2-2, now derived from the rows) or a
  // capture/seed transition owns the state. Orphan rowsData entries count:
  // a superseded add can strand a 'loading' entry for a row that never
  // committed — the same stranded-status class the bare-entry settle
  // releases (CR-5-1), and until it lands the busy window must hold.
  const rowsLoading = Object.values(rowsData).some(
    (d) => d.status === 'loading',
  );
  const busy = rowsLoading || capturing || seeding;
  // The busy hint is only meaningful WHILE the plot is busy: when the window
  // closes — a query lands, a seed settles as not-found/error, a capture
  // finishes — the "try again shortly" notice is stale by definition, so it
  // clears with the window. Cap-rejection and failed-add notices are not
  // busy-scoped; the functional update leaves any other notice untouched.
  useEffect(() => {
    if (!busy) {
      setPlotNotice((prev) => (prev === PLOT_BUSY_NOTICE ? null : prev));
    }
  }, [busy]);
  // The loader reads statuses through this mirror: the in-flight skip must
  // see the CURRENT rows, and putting rowsData in the loader's deps would
  // churn every caller's closure on every row commit.
  const rowsDataRef = useRef(rowsData);
  rowsDataRef.current = rowsData;
  // The registry's synchronous mirror, for the same reason: the loader
  // resolves a row's channels through it, and an op that registers channels
  // and queries in the same tick (an add, a seed) must be visible to the
  // loader before any re-render lands.
  const channelsByIdRef = useRef(channelsById);
  channelsByIdRef.current = channelsById;
  // Register channels into the registry (it accumulates — removals drop
  // rows, not registry entries) and keep the mirror in step.
  const registerChannels = useCallback((channels: PlotChannel[]) => {
    const merged = { ...channelsByIdRef.current };
    for (const c of channels) merged[c.id] = c;
    channelsByIdRef.current = merged;
    setChannelsById(merged);
  }, []);
  // The seeded baseline's frozen zoom window (epoch ms) — the seeded
  // session's INITIAL viewport (design D7's zoom refinement). Set when a
  // seed commits (null when the capture was unzoomed — always set, so a
  // previous code's window can never leak into the next), cleared when a
  // user plot operation commits: after that the session behaves like a
  // normal Explore (the plot's zoom-to-fit returns to the queried range —
  // the plot's own range).
  const [seededZoom, setSeededZoom] = useState<[number, number] | null>(null);
  // The synchronous mirror: the seed's onCommit sets this in a batch that
  // carries no rows/queriedRange change, so the add callback's closure
  // would capture the PRE-commit value — the add path's view fallback
  // (the stack's window when no zoom has settled) reads it at commit time.
  const seededZoomRef = useRef(seededZoom);
  seededZoomRef.current = seededZoom;

  // Clear-then-set so repeated identical messages still announce (live
  // regions only fire on DOM changes); the small delay avoids colliding
  // with in-flight focus/announcement speech (Modern Web Guidance).
  const announce = useCallback((text: string) => {
    setAnnouncement('');
    window.setTimeout(() => setAnnouncement(text), 60);
  }, []);

  // The loud op-feedback pair: the polite sr-only announce (assistive
  // tech) AND the visible plot notice (a sighted user sees the reason).
  // Both fire together — visible AND announced, never either/or.
  const announcePlotNotice = useCallback(
    (text: string) => {
      announce(text);
      setPlotNotice(text);
    },
    [announce],
  );

  const loadRowsForRange = useCallback(
    async (
      targetRows: Row[],
      range: Range,
      opts?: {
        successMessage?: string;
        /**
         * Bucket count for the query — the snapshot seed's STORED count
         * (replay fidelity, D6/D8): the recipient's window size must not
         * alter the cited resolution. ONLY the seed path passes it; every
         * live query omits it and the loader derives a count per row from
         * the stack's measured width — densityCappedBuckets per row's OWN
         * channels, so per-row density caps may differ (D3).
         */
        buckets?: number;
        /**
         * Commit the shared range — invoked ONLY when every ATTEMPTED row
         * succeeded (in-flight-skipped rows don't count).
         */
        onCommit?: () => void;
        /**
         * Restore the prior state — invoked when any attempted row failed:
         * the range does not advance over stale data. Receives the first
         * failure's server message.
         */
        onFailure?: (message: string) => void;
        /**
         * True when the caller's state was superseded while the queries
         * were in flight (the seed's code changed mid-query, CR-2-1; an op
         * started before a route navigation, CR-3-2): every commit —
         * per-row AND shared — is then dropped SILENTLY (no announce, no
         * state mutation — the current route's state always wins), so a
         * stale lookup or op can never write over the newer code's route.
         * Adds commit only on success, so a dropped add simply commits
         * nothing; a dropped remove must NOT roll back the new state.
         */
        isStale?: () => boolean;
        /**
         * The generation token this loader started under — the same token
         * the isStale closure compares against (CR-5-1). Recorded in
         * lastLoadGenRef alongside the rows' 'loading' status, so the bare
         * branch can tell a stranded status (superseded token — the
         * loader can never commit) from a live one (current token — it
         * will still settle). Every loader passes its token.
         */
        gen?: number;
      },
    ) => {
      if (opts?.gen !== undefined) lastLoadGenRef.current = opts.gen;
      // A starting query clears the seed-failure callout: the session is
      // attempting fresh data (the flat plot's load did the same to its
      // series error). The plot notice goes with it — a stale rejection or
      // busy hint must not ride a fresh attempt.
      setSeedError(null);
      setPlotNotice(null);
      // The bucket count actually queried (plot-resolution D1/D6): the
      // snapshot-seed path passes its STORED count; every LIVE query
      // derives one bucket per pixel column from the stack's measured
      // width — falling back to DEFAULT_BUCKETS only before the first
      // measurement (no plot mounted yet, or jsdom's zero-width container).
      // The density floor then caps each row's count at what the span can
      // fill at THAT ROW's finest sample interval: buckets below that
      // width come back EMPTY — nulls that break the line and the band —
      // and the cap is deterministic from the row's channels and the
      // range, so replay re-derives the same grid.
      const plotWidth = measuredPlotWidth() ?? DEFAULT_BUCKETS;
      // In-flight skip (D3): a row whose query is already running is not
      // queued — its current query lands, the next settle re-reports.
      // Skipped rows are excluded from the shared commit's accounting.
      const attempted: Row[] = [];
      for (const row of targetRows) {
        if (rowsDataRef.current[row.id]?.status === 'loading') continue;
        attempted.push(row);
      }
      // Every attempted row opens 'loading' in one batch — the busy window
      // and the per-row spinners derive from it immediately, and the
      // previous traces stay on screen while a re-query runs (D10).
      setRowsData((prev) => {
        const next = { ...prev };
        for (const row of attempted) {
          next[row.id] = {
            series: prev[row.id]?.series ?? null,
            status: 'loading',
            error: null,
            buckets: prev[row.id]?.buckets ?? 0,
          };
        }
        return next;
      });
      let firstError: string | null = null;
      // D7: one series query per row, fired concurrently; each row commits
      // INDEPENDENTLY to its own rowsData entry — a row's failure never
      // touches another row's data (D10).
      await Promise.allSettled(
        attempted.map(async (row) => {
          const channels = row.channelIds
            .map((id) => channelsByIdRef.current[id])
            .filter((c): c is PlotChannel => c !== undefined);
          const buckets =
            opts?.buckets ?? densityCappedBuckets(channels, range, plotWidth);
          try {
            const data = await fetchSeries(channels, range, buckets);
            if (opts?.isStale?.()) return;
            setRowsData((prev) => ({
              ...prev,
              [row.id]: { series: data, status: 'ok', error: null, buckets },
            }));
          } catch (err) {
            if (opts?.isStale?.()) return;
            const message = err instanceof Error ? err.message : String(err);
            if (firstError === null) firstError = message;
            setRowsData((prev) => ({
              ...prev,
              [row.id]: {
                series: prev[row.id]?.series ?? null,
                status: 'error',
                error: message,
                buckets: prev[row.id]?.buckets ?? 0,
              },
            }));
          }
        }),
      );
      if (opts?.isStale?.()) return;
      // The SHARED range commit runs only when every attempted row
      // succeeded: a failed zoom re-query must not advance the committed
      // range over stale data (the flat plot's rule — now per row). The
      // previous chart stays visible on failure (US-ts.series); the failed
      // row's strip carries the server's verbatim message (D10).
      if (firstError === null) {
        opts?.onCommit?.();
        if (opts?.successMessage) announce(opts.successMessage);
      } else {
        opts?.onFailure?.(firstError);
        announce(firstError);
      }
    },
    [announce, measuredPlotWidth],
  );

  // Reset the plot to a normal, empty Explore: no rows, no queried range,
  // no lens/zoom bookkeeping, no per-row state, no cursor. The landing for
  // every seed path that must not strand state under this URL (CR-3-5) —
  // and for the abandoned-seed settle (CR-3-1). Cursor and focus state go
  // with the rows: they must never outlive the row they describe (G1).
  const resetPlotToEmpty = useCallback(() => {
    setRows([]);
    setRowsData({});
    setQueriedRange(null);
    setLensWindow(null);
    setSeededZoom(null);
    setNewRowWindows(null);
    setExpandedId(null);
    setPointerTime(null);
    setSourceRowId(null);
    setPlotNotice(null);
    // The rollback lands on a clean, fully usable LIVE Explore: the
    // frozen tag set and any tag selection go with the rolled-back plot.
    setFrozenTags(null);
    setFrozenRunIds(new Set());
    setSelectedTagId(null);
  }, []);

  // Seed a snapshot-seeded session: one imperative lookup per code visit,
  // then the normal row-load path with the FROZEN parameters (D2/D4/D8 —
  // the seed lands as ONE overlay row over the captured channels; the open
  // re-queries through the exact series path, error semantics included).
  // Optimistic commit with rollback: leaving a failed seed committed would
  // strand channels under this URL, and a dead end is exactly what the
  // not-found/failure states must never become.
  //
  // No cancellation on cleanup (the toggleExpand precedent): StrictMode's
  // double-effect must not cancel the one lookup the ref guard allows — the
  // ref makes re-runs no-ops, and the generation guard (CR-2-1) drops the
  // commits of any lookup whose code was superseded while in flight.
  // Invariant (CR-3-1, restated post-CR-5-1): every exit path from a seed
  // settles the rows' statuses — found hands them to its row load (which
  // always commits or rolls back), and the not-found/error landings settle
  // them themselves. A stale drop leaves the statuses ALONE (the
  // superseding route owns them): on a code route the superseding seed's
  // landing settles what the drop stranded; on bare /explore — where CR-3-2
  // forbids the generation bump that would force a settle — the bare
  // branch's entry settle does (CR-5-1).
  useEffect(() => {
    if (code === undefined) {
      // Leaving snapshot mode: the ref reset makes an in-flight lookup's
      // late commit stale (the guard below drops it), so an abandoned seed
      // never hijacks the bare session's plot. A seed that already
      // committed keeps its state — plot state is ephemeral by design —
      // and outcomes are stored per code, so a revisit re-applies or
      // re-seeds. The frozen tag set does NOT keep: the bare session is a
      // live Explore (new rows' runs need live tags, and the seeded rows'
      // runs would otherwise strand on a frozen set no feed can refresh);
      // a revisit re-seeds it from the stored outcome.
      snapshotFetchRef.current = null;
      setFrozenTags(null);
      setFrozenRunIds(new Set());
      // CR-5-1: settle STRANDED 'loading' rows at bare entry. The
      // double-navigation interleave — an op in flight on bare → navigate
      // to a code (the generation bumps) → back to bare before the lookup
      // resolves — drops the op's late commit (stale token) AND the code's
      // lookup (the ref guard) WITHOUT touching the statuses: nothing in
      // flight can ever release them, and bare /explore strands frozen
      // ('loading' forever — the busy guards swallow every op). The gate
      // mirrors CR-3-1's stranded precondition plus the generation check:
      // only rows whose latest loader is SUPERSEDED (lastLoadGenRef ≠
      // current) are stranded — a live loader (token current: an op started
      // on bare and never navigated away, or a code-route loader across
      // CR-3-2's no-bump navigation) will still settle itself and must not
      // be clobbered. The settle releases ONLY the status, to the value
      // each row's own state actually shows: the dropped ops committed
      // nothing (adds/reloads commit on success only), so a row's real
      // state is its pre-op state — a settled prior trace ('ok': the user's
      // chart survives the detour, the CR-2-2 gate's own principle) or no
      // trace ('idle'). Late resolves after the settle are status-neutral
      // by construction: every drop path returns before touching a status.
      if (lastLoadGenRef.current !== snapshotGenRef.current) {
        setRowsData((prev) => {
          let touched = false;
          const next: Record<string, RowData> = {};
          for (const [id, data] of Object.entries(prev)) {
            if (data.status === 'loading') {
              touched = true;
              next[id] = {
                ...data,
                status: data.series !== null ? 'ok' : 'idle',
              };
            } else {
              next[id] = data;
            }
          }
          return touched ? next : prev;
        });
      }
      return;
    }
    if (snapshotFetchRef.current === code) return; // StrictMode/dep re-run
    snapshotFetchRef.current = code;
    // Claim the generation BEFORE any async work: every superseding run
    // bumps it, so commits from here on are dropped once the code moves on.
    const gen = ++snapshotGenRef.current;

    // The found landing, shared by the re-apply and fresh-lookup paths
    // (D8): ONE overlay row over the captured channels, queried at the
    // snapshot's STORED bucket count, the frozen zoom window as the initial
    // viewport. The seed REPLACES the plot state, so the per-row state
    // resets with it — including any stranded 'loading' entry a superseded
    // op left behind (the CR-3-1 settle, in its found form).
    const seedFound = (snap: Snapshot, seedGen: number) => {
      const channels = toPlotChannels(snap.channels);
      const range: Range = { from: snap.from, to: snap.to };
      const row = newRow(channels.map((c) => c.id));
      registerChannels(channels);
      setRows([row]);
      setRowsData({});
      // The frozen tag set seeds in the SAME batch as the channels
      // (annotations design D3 / REQ-ann.snapshot): the seeded session
      // renders the frozen set and NEVER queries the live table — the
      // feeds pause while frozenTags is set, so post-capture changes
      // cannot leak.
      setFrozenTags(snap.tags);
      // The annotate mode goes off with the freeze: placement is off in
      // the seeded session, and it must not resume on the way out.
      setTagMode(false);
      // The captured runs ride along (CR-ann-7): the inspector's Tags
      // section speaks for these runs' frozen tags; any other run's tags
      // are unavailable in this session, and it says so.
      setFrozenRunIds(new Set(channels.map((c) => c.runId)));
      // Same batch as the rows (CR-4-1): the seed IS a scope entry.
      scopePlottedRuns(channels);
      setQueriedRange(range);
      setLensWindow(null);
      void loadRowsForRange([row], range, {
        buckets: snap.buckets,
        gen: seedGen,
        isStale: () => snapshotGenRef.current !== seedGen,
        // The frozen zoom window becomes the seeded session's initial
        // viewport (D7 zoom refinement) — committed in the same batch as
        // the series, so the row's plot creation applies it right away
        // (uPlot's scale window is per-creation, so the window has to ride
        // the commit, not a post-hoc handle call). Always set (null when
        // unzoomed): the previous code's window must not leak.
        onCommit: () => setSeededZoom(snapshotZoomWindow(snap)),
        onFailure: (message) => {
          // Roll back to EMPTY, not to the prior state (CR-3-5): the prior
          // state can be another session's — or another code's — plot state
          // under this URL. The workspace lands on a clean, fully usable
          // Explore, and the loud failure (a frozen channel's run was
          // deleted) rides the session-level callout — the rolled-back row
          // took its strip with it.
          resetPlotToEmpty();
          setSeedError(message);
        },
      });
    };

    const stored = snapshotOutcomes[code];
    if (stored) {
      // Back/Forward to a previously-visited code: re-apply its stored
      // outcome — no refetch. The plot state is re-derived from the record
      // (found → the frozen definition) or reset (not-found/error → a
      // normal, empty Explore), so another code's channels can never strand
      // under this URL (CR-2-1's permanent-"loading" failure mode).
      if (stored.kind === 'found') {
        seedFound(stored.snapshot, gen);
      } else {
        // not-found / error: no plot to derive — reset to the normal, empty
        // Explore under the stored callout.
        resetPlotToEmpty();
        setSeedError(null);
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
        // EVERY exit path from a seed settles the statuses (CR-3-1). If
        // the previous route left a row query in flight (a 'loading'
        // entry), that query is now stale — this seed's generation claim
        // supersedes it — and its commit is dropped silently. Without a
        // settle here the workspace strands in permanent 'loading': frozen
        // spinner, Reload/Snapshot/row-remove disabled, re-adds swallowed
        // by the busy guard. The not-found/error landings below roll the
        // abandoned seed's optimistic plot state back to EMPTY and release
        // the statuses; a SETTLED previous state is left alone — the user's
        // plot survives a not-found detour (the CR-2-2 seed window). The
        // closure's rowsData is the landing-time truth: plot operations are
        // blocked while a seed is in flight, and an abandoned query can
        // never commit as non-stale, so the statuses cannot change
        // mid-window.
        const settleAbandonedSeed = () => {
          if (!Object.values(rowsData).some((d) => d.status === 'loading')) {
            return;
          }
          resetPlotToEmpty();
          setSeedError(null);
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
        seedFound(snap, gen);
      });
    // The ref guard makes re-runs no-ops; rowsData feeds the CR-3-1 settle
    // (the statuses are frozen while a seed is in flight, so this
    // effect-run's closure is the landing-time truth).
  }, [
    code,
    snapshotOutcomes,
    loadRowsForRange,
    rowsData,
    announce,
    scopePlottedRuns,
    registerChannels,
    resetPlotToEmpty,
  ]);

  //
  // ?run= entry (bare /explore only, D11)
  //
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

  //
  // Offense-jump entry (reviews amendment A2's D2): the board's chips
  // navigate here with additive params — ?run=&chan=&from=&to=&check= —
  // that plot the channel as a row and set the window to the anchor (a
  // point anchor widened to a readable window centered on the instant).
  // Transient navigation with no stored state: the amendment's recorded
  // deviation from plot-link's rejection of direct URL encoding (that
  // rejection was about snapshot share identity — staleness, bloat; these
  // params carry neither).
  //
  const jump = useMemo(() => {
    const chan = searchParams.get('chan');
    const from = searchParams.get('from');
    if (chan === null || from === null) return null;
    return {
      chan,
      from,
      to: searchParams.get('to') ?? from,
      check: searchParams.get('check'),
      runId: searchParams.get('run') ?? '',
    };
  }, [searchParams]);

  // The run's channels resolve the jump's channel name to a plotted
  // channel; paused until a jump is actually in the address.
  const [jumpChannelsState] = useQuery({
    query: runChannelsQuery,
    variables: { runId: jump?.runId ?? '' },
    pause: jump === null,
  });

  const jumpResolvedRef = useRef(false);
  const [jumpWindow, setJumpWindow] = useState<[number, number] | null>(null);
  const [jumpAdd, setJumpAdd] = useState<PlotChannel | null>(null);
  // The lane's marks ride the jumped row once it exists (A2's D2 frame).
  const [jumpMark, setJumpMark] = useState<{
    channelId: string;
    mark: OffenseMark;
  } | null>(null);
  const [marksByRow, setMarksByRow] =
    useState<Record<string, readonly OffenseMark[]> | null>(null);

  // The instant as epoch ms: parseEpochUs keeps the stored fraction's
  // microseconds; the window works in milliseconds. (Module-scope helper
  // — the effects below read it without re-declaring per render.)
  useEffect(() => {
    if (jump === null || jumpResolvedRef.current) return;
    if (jumpChannelsState.fetching && !jumpChannelsState.data) return;
    if (jumpChannelsState.data === undefined) return;
    jumpResolvedRef.current = true;
    const channel = jumpChannelsState.data.runChannels.find(
      (c) => c.name === jump.chan,
    );
    if (channel === undefined) {
      // The board disables chips whose channel the run lacks; a hand-built
      // URL still lands here, so the miss is a visible reason, not silence.
      announcePlotNotice(`channel "${jump.chan}" is not in run ${jump.runId}`);
      return;
    }
    const fromMs = anchorMs(jump.from);
    const toMsValue = anchorMs(jump.to);
    let win: [number, number];
    if (jump.to === jump.from || toMsValue <= fromMs) {
      // A point anchor widens to a readable window centered on the
      // instant, clamped to the channel's own bounds so the widened
      // window never runs past the run.
      const half = POINT_JUMP_WINDOW_MS / 2;
      let lo = fromMs - half;
      let hi = fromMs + half;
      const minMs = channel.tsMin === null ? null : anchorMs(channel.tsMin);
      const maxMs = channel.tsMax === null ? null : anchorMs(channel.tsMax);
      if (minMs !== null && lo < minMs) {
        lo = minMs;
        hi = Math.min(hi, minMs + 2 * half);
      }
      if (maxMs !== null && hi > maxMs) {
        hi = maxMs;
        lo = Math.max(lo, maxMs - 2 * half);
      }
      win = [lo, hi];
    } else {
      win = [fromMs, toMsValue];
    }
    setJumpWindow(win);
    setSeededZoom(win);
    setJumpAdd({
      id: channel.id,
      name: channel.name,
      unit: channel.unit,
      sourceColumn: channel.sourceColumn,
      valueType: channel.valueType,
      metadata: channel.metadata,
      rowCount: channel.rowCount,
      tsMin: channel.tsMin,
      tsMax: channel.tsMax,
      runId: jump.runId,
      runName: runs.find((r) => r.id === jump.runId)?.name ?? jump.runId,
    });
    setJumpMark({
      channelId: channel.id,
      mark: { from: fromMs, to: jump.to === jump.from ? null : toMsValue },
    });
  }, [jump, jumpChannelsState, runs, announcePlotNotice]);

  // The marks attach to the row the add created, once it exists.
  useEffect(() => {
    if (jumpMark === null) return;
    const row = rows.find((r) => r.channelIds.includes(jumpMark.channelId));
    if (row === undefined) return;
    setMarksByRow((prev) => ({ ...(prev ?? {}), [row.id]: [jumpMark.mark] }));
    setJumpMark(null);
  }, [rows, jumpMark]);

  // The provenance line ("jumped from review check …"): dismissal is
  // session-scoped (sessionStorage keyed by the check), so a reload inside
  // the session stays dismissed while a NEW jump re-arms the line.
  const jumpProvenance = jump?.check ?? null;
  const [provenanceDismissed, setProvenanceDismissed] = useState(() =>
    jumpProvenance !== null &&
    window.sessionStorage.getItem(JUMP_PROVENANCE_KEY) === jumpProvenance,
  );
  useEffect(() => {
    setProvenanceDismissed(
      jumpProvenance !== null &&
        window.sessionStorage.getItem(JUMP_PROVENANCE_KEY) === jumpProvenance,
    );
  }, [jumpProvenance]);
  const dismissJumpProvenance = () => {
    if (jumpProvenance !== null) {
      window.sessionStorage.setItem(JUMP_PROVENANCE_KEY, jumpProvenance);
    }
    setProvenanceDismissed(true);
  };

  const addChannels = useCallback(
    (channels: PlotChannel[], targetRowId: string | null = null) => {
      // Deduped within the batch (a dragged set may repeat ids).
      const batch: PlotChannel[] = [];
      for (const c of channels) {
        if (batch.some((b) => b.id === c.id)) continue;
        batch.push(c);
      }
      if (batch.length === 0) return;
      // One plot operation at a time (round 2, R2-1's race class; CR-2-2
      // extends the window over the capture/seed transitions): a query, a
      // capture, or a seed in flight owns the plot state — concurrent
      // adds/removes would commit or roll back over each other's work (the
      // stranded-unremovable-row class). The loading spinner is the visual
      // feedback; the busy notice (visible + announced) tells the user why
      // their action did not take.
      if (busy) {
        announcePlotNotice(PLOT_BUSY_NOTICE);
        return;
      }
      // The registry accumulates every channel that enters a row — the
      // synchronous mirror must carry the batch before the loader resolves
      // the rows' channels.
      registerChannels(batch);
      // Place each channel: onto the row under the drop, or out to its own
      // new row when the target is null (a drop on empty plot space, Enter
      // on a focused channel, the inspector). A plotted channel MOVES with
      // it — exactly-one-row semantics (D1) — and a cap rejection leaves
      // the rejected channel's row untouched, surfacing as the visible
      // notice + announce below (REQ-ts.row-merge's "visible reason").
      let next = rows;
      let rejected: string | null = null;
      for (const c of batch) {
        const result = moveChannelToRow(next, c.id, targetRowId);
        if (result.error !== null && rejected === null) {
          rejected = result.error;
        }
        next = result.rows;
      }
      // The rejection reason owes the user a VISIBLE answer even when
      // every member was rejected — the typical drop onto a full row moves
      // nothing, and the early return must not swallow the reason.
      if (rejected !== null) announcePlotNotice(rejected);
      // Nothing moved and nothing rejected — every drop was a no-op (a
      // channel dropped back onto its own row): no query, no feedback (the
      // flat plot's idempotency guard, now the model's identity return).
      if (next === rows) return;
      // The rows THIS add creates (a drop on empty space starts one row per
      // channel; a merge onto an existing row creates none).
      const addedIds = next
        .filter((r) => !rows.some((old) => old.id === r.id))
        .map((r) => r.id);
      const range = plotRange(
        flattenRows(next)
          .map((id) => channelsByIdRef.current[id])
          .filter((c): c is PlotChannel => c !== undefined),
        queriedRange,
      );
      // Query first, commit rows only on success (R-4, review round 1): a
      // failed add must not leave a row behind — on failure nothing commits
      // and adding again re-attempts.
      // CR-3-2: the generation guard extends to the op paths (see
      // loadRowsForRange's isStale) — an add superseded by a route
      // navigation is dropped silently; the current route's state always
      // wins.
      const gen = snapshotGenRef.current;
      const lensGen = lensBroadcastGenRef.current;
      void loadRowsForRange(next, range, {
        // A cap rejection is the louder message — the success announce
        // would overwrite it in the live region.
        successMessage:
          rejected === null
            ? batch.length === 1
              ? `Added ${batch[0].name} to plot`
              : `Added ${batch.length} channels to plot`
            : undefined,
        gen,
        isStale: () => snapshotGenRef.current !== gen,
        // A failed add commits no row, so no row-level strip can render
        // (R-4): the plot notice carries the server's reason visibly
        // (E2E-OBS-2), and the loader's announce repeats it.
        onFailure: (message) => setPlotNotice(message),
        onCommit: () => {
          setRows(next);
          setQueriedRange(range);
          // A user operation: the session is a normal Explore from here —
          // the seeded frozen zoom must not ride the graph recreation.
          setSeededZoom(null);
          // The add preserves the stack's view (CDR item 7): the view is
          // the window the stack is showing — the live lens (a settle that
          // broadcast a newer window during the load owns it), else the
          // seeded window before this commit clears it; both mirrors read
          // the CURRENT values at commit time. The new rows open at it,
          // and the lens keeps speaking it, so rows, lens, and the axis
          // strip agree after the commit. The DATA range is the union
          // (`range` above) — the view is the lens, the data is the
          // committed range.
          const view = lensWindowRef.current ?? seededZoomRef.current;
          setNewRowWindows(
            view === null || addedIds.length === 0
              ? null
              : Object.fromEntries(addedIds.map((id) => [id, view])),
          );
          // A settle that broadcast during the load owns the lens (the
          // generation guard); otherwise the lens SURVIVES the add — the
          // existing rows keep their windows through the in-place swap, so
          // clearing it would leave the strip speaking the queried range
          // over rows still showing the zoom.
          if (lensBroadcastGenRef.current === lensGen) setLensWindow(view);
        },
      });
    },
    [
      rows,
      queriedRange,
      busy,
      loadRowsForRange,
      registerChannels,
      announcePlotNotice,
    ],
  );

  // The jump's add commits once the anchor's window is the committed
  // zoom: the add path's view fallback reads the seeded zoom's synchronous
  // mirror at commit time, so waiting for the state (not just the call)
  // lands the new row's query at the anchor's window instead of the
  // stack's empty view.
  useEffect(() => {
    if (jumpAdd === null || jumpWindow === null) return;
    if (
      seededZoom === null ||
      seededZoom[0] !== jumpWindow[0] ||
      seededZoom[1] !== jumpWindow[1]
    ) {
      return;
    }
    const channel = jumpAdd;
    setJumpAdd(null);
    addChannels([channel], null);
  }, [jumpAdd, jumpWindow, seededZoom, addChannels]);

  // Single-channel adds (Enter on a focused channel, the inspector): the
  // same commit path, no drop target — the channel starts its own row.
  const addChannel = useCallback(
    (channel: PlotChannel) => addChannels([channel]),
    [addChannels],
  );

  const removeChannel = useCallback(
    (id: string) => {
      // One plot operation at a time (round 2, R2-1; CR-2-2 extends the
      // window): see addChannels. The guard stays even though removal no
      // longer queries — an add/seed in flight commits a rows array
      // computed BEFORE this removal, so committing here too would let the
      // later commit resurrect the removed channel.
      if (busy) {
        announcePlotNotice(PLOT_BUSY_NOTICE);
        return;
      }
      const sourceRow = rowOfChannel(rows, id);
      if (!sourceRow) return;
      const target = channelsById[id];
      // Pure client-side removal — NO re-query. The surviving rows' buckets
      // at the queried range are exactly what the server already returned:
      // each channel's aggregation is computed independently, so dropping
      // one cannot change another's data, and the queried range is
      // untouched. The old path re-queried the survivors (a full round
      // trip — ~0.5s+ measured against the bench server) while the removed
      // channel's line lingered on the graph until the response landed
      // (Mark, demo: "why is there a delay when removing a channel?
      // shouldn't that be almost instant?"). It is now: the row stack AND
      // the traces filter in the same commit. With no query there is no
      // failure path — the optimistic-remove/rollback dance (R-4) is moot.
      const next = removeChannelFromRows(rows, id);
      setRows(next);
      setRowsData((prev) => pruneRowsData(prev, next));
      // G1: cursor and focus state must not outlive their row — a removed
      // source row would leave a phantom crosshair and legend values in
      // every other row.
      if (sourceRowId !== null && !next.some((r) => r.id === sourceRowId)) {
        setSourceRowId(null);
        setPointerTime(null);
      }
      if (expandedId !== null && !next.some((r) => r.id === expandedId)) {
        setExpandedId(null);
      }
      // A user operation: the seeded frozen zoom must not ride the graph
      // recreation (see addChannel).
      setSeededZoom(null);
      setSeedError(null);
      setPlotNotice(null);
      // Announce on EVERY path — the last-row branch below returns early,
      // and a silent removal is exactly the feedback gap removal's
      // instantaneity would otherwise open.
      announce(`Removed ${target?.name ?? id} from plot`);
      if (next.length === 0) {
        // Last row: nothing left to show.
        setQueriedRange(null);
        setLensWindow(null);
      }
    },
    [
      rows,
      channelsById,
      busy,
      sourceRowId,
      expandedId,
      announce,
      announcePlotNotice,
    ],
  );

  // The row's × removes the WHOLE row — every channel in it — under the
  // same instant, query-free rule as removeChannel.
  const removeRow = useCallback(
    (rowId: string) => {
      if (busy) {
        announcePlotNotice(PLOT_BUSY_NOTICE);
        return;
      }
      const row = rows.find((r) => r.id === rowId);
      if (!row) return;
      const names = row.channelIds.map((id) => channelsById[id]?.name ?? id);
      const next = rows.filter((r) => r.id !== rowId);
      setRows(next);
      setRowsData((prev) => pruneRowsData(prev, next));
      // G1: the cursor and focus state leave with the row they describe.
      if (sourceRowId === rowId) {
        setSourceRowId(null);
        setPointerTime(null);
      }
      if (expandedId === rowId) setExpandedId(null);
      setSeededZoom(null);
      setSeedError(null);
      setPlotNotice(null);
      announce(
        names.length === 1
          ? `Removed ${names[0]} from plot`
          : `Removed ${names.length} channels from plot`,
      );
      if (next.length === 0) {
        setQueriedRange(null);
        setLensWindow(null);
      }
    },
    [
      rows,
      channelsById,
      busy,
      sourceRowId,
      expandedId,
      announce,
      announcePlotNotice,
    ],
  );

  // A row was dragged onto another: pure reorder, no query (the stack's
  // order is layout, not data).
  const handleReorder = useCallback(
    (dragId: string, targetId: string, after: boolean) => {
      setRows((prev) => reorderRows(prev, dragId, targetId, after));
    },
    [],
  );

  // Focus mode: one row at a time; the same id collapses back to the stack.
  const toggleRowExpand = useCallback(
    (rowId: string) => {
      // Focusing a collapsed row means restoring it first (item 18): the
      // manual-collapse flag survives focus cycles, so focus never
      // engages with a folded row — the control restores instead. (The
      // UI cannot reach this: a folded strip carries no focus button —
      // but the state machine stays total.)
      const target = rows.find((r) => r.id === rowId);
      if (target?.folded) {
        setRows((prev) =>
          prev.map((r) => (r.id === rowId ? { ...r, folded: false } : r)),
        );
        return;
      }
      setExpandedId((prev) => (prev === rowId ? null : rowId));
    },
    [rows],
  );

  // Per-row manual collapse (item 18): fold JUST this row to a header
  // strip — the flag lives on the row (session-only, like the rows) and
  // SURVIVES focus cycles. Folding the focused row exits focus with it:
  // a strip is not a focus-mode panel, and the maximize/minimize pair
  // never disagree about the row's state.
  const toggleRowFold = useCallback((rowId: string) => {
    setRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, folded: !r.folded } : r)),
    );
    setExpandedId((prev) => (prev === rowId ? null : prev));
  }, []);

  // Per-channel collapse (item 17): view state on the row — the row's
  // query shape is unchanged (collapsed channels stay in the query; the
  // plot hides their traces and refits its y frame), so there is no busy
  // guard and no re-query: expanding is instant. Capture carries the
  // whole row (the flat channel list is untouched).
  const toggleChannelCollapse = useCallback(
    (rowId: string, channelId: string) => {
      setRows((prev) =>
        prev.map((r) =>
          r.id === rowId
            ? {
                ...r,
                collapsedChannelIds: r.collapsedChannelIds.includes(channelId)
                  ? r.collapsedChannelIds.filter((id) => id !== channelId)
                  : [...r.collapsedChannelIds, channelId],
              }
            : r,
        ),
      );
    },
    [],
  );

  const expandAllChannels = useCallback((rowId: string) => {
    setRows((prev) =>
      prev.map((r) =>
        r.id === rowId && r.collapsedChannelIds.length > 0
          ? { ...r, collapsedChannelIds: [] }
          : r,
      ),
    );
  }, []);

  // The shared cursor (D4; the dual-cursor amendment): whichever row the
  // pointer hovers owns it, and the stack broadcasts the RAW pointer time to
  // the others — each floors it to its own latest data point. A cleared
  // cursor (the pointer left the plot) also releases the source.
  const handleCursor = useCallback((rowId: string, t: number | null) => {
    setSourceRowId(t === null ? null : rowId);
    setPointerTime(t);
  }, []);

  //
  // Run removal from scope (D11 amendment + Mark's 2026-12-08 ask)
  //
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
      const plotted = flatChannels.filter((c) => c.runId === runId);
      if (plotted.length === 0) {
        applyRunRemoval(runId);
        return;
      }
      // Dropping channels is a plot operation: the same busy window as
      // add/remove/seed — an in-flight commit would carry a rows array
      // computed before this removal (the CR-2-2 window).
      if (busy) {
        announcePlotNotice(PLOT_BUSY_NOTICE);
        return;
      }
      setScopeRemoval({
        runId,
        runName: plotted[0].runName,
        channels: plotted,
        gen: snapshotGenRef.current,
      });
    },
    [flatChannels, busy, announcePlotNotice, applyRunRemoval],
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
    if (busy) {
      announcePlotNotice(PLOT_BUSY_NOTICE);
      return;
    }
    removalConfirmedRef.current = true;
    applyRunRemoval(removal.runId);
    // The same client-side drop removeChannel does, batched over the run's
    // channels: the rows AND the traces filter in one commit, no re-query
    // (the survivors' buckets at the queried range are exactly what the
    // server already returned — each channel aggregates independently).
    const removedIds = new Set(removal.channels.map((c) => c.id));
    const next = rows
      .map((r) => ({
        ...r,
        channelIds: r.channelIds.filter((id) => !removedIds.has(id)),
      }))
      .filter((r) => r.channelIds.length > 0);
    setRows(next);
    setRowsData((prev) => pruneRowsData(prev, next));
    // G1: cursor and focus state leave with the rows they describe.
    if (sourceRowId !== null && !next.some((r) => r.id === sourceRowId)) {
      setSourceRowId(null);
      setPointerTime(null);
    }
    if (expandedId !== null && !next.some((r) => r.id === expandedId)) {
      setExpandedId(null);
    }
    // A user operation: the seeded frozen zoom must not ride the recreation.
    setSeededZoom(null);
    setSeedError(null);
    setPlotNotice(null);
    if (next.length === 0) {
      // Last row: nothing left to show.
      setQueriedRange(null);
      setLensWindow(null);
    }
    setScopeRemoval(null);
    announce(
      `Removed ${removal.runName} from explore; ${removal.channels.length} plotted ` +
        `${removal.channels.length === 1 ? 'channel' : 'channels'} removed from the plot`,
    );
  }, [
    scopeRemoval,
    applyRunRemoval,
    rows,
    busy,
    sourceRowId,
    expandedId,
    announce,
    announcePlotNotice,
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
    // The visible window comes from the first registered row — after the
    // lens broadcast every row shares it, so any row speaks for the stack.
    let visible: [number, number] | null = null;
    for (const handle of rowHandlesRef.current.values()) {
      visible = handle?.getVisibleXRange() ?? null;
      if (visible) break;
    }
    if (!visible || rows.length === 0) return;
    // One plot operation at a time (round 2, R2-1; CR-2-2 extends the
    // window): a zoom re-query must not interleave with an in-flight
    // add/remove, capture, or seed.
    if (busy) {
      announcePlotNotice(PLOT_BUSY_NOTICE);
      return;
    }
    const range: Range = plotQueryRange(visible[0], visible[1]);
    // The range commit moves into the success path (the add/remove
    // onCommit pattern — plot-link's adjacent-wart fix): a failed zoom
    // re-query must not advance the committed range over stale data. The
    // shared commit runs only when every attempted row succeeded.
    // CR-3-2: the generation guard extends to the op paths (see
    // loadRowsForRange's isStale) — a reload superseded by a route
    // navigation is dropped silently (no range commit, no rollback, no
    // announce).
    const gen = snapshotGenRef.current;
    const lensGen = lensBroadcastGenRef.current;
    void loadRowsForRange(rows, range, {
      successMessage: 'Plot re-queried at the current range',
      gen,
      isStale: () => snapshotGenRef.current !== gen,
      onCommit: () => {
        setQueriedRange(range);
        // A user operation: the seeded frozen zoom must not ride the
        // graph recreation (see addChannel), and the lens is the new
        // queried range's business now — unless a settle broadcast a
        // newer lens during the load; that one owns the lens.
        setSeededZoom(null);
        if (lensBroadcastGenRef.current === lensGen) setLensWindow(null);
      },
    });
  }, [rows, busy, loadRowsForRange, announcePlotNotice]);

  // Map-zoom (plot-resolution amendment A1) + the CDR item 8 shared zoom
  // path: apply a settled visible window to the stack. The settle report
  // (a wheel/drag gesture going quiet), the toolbar's zoom buttons, and the
  // hotkeys ALL ride this one path — no parallel zoom logic. Two halves:
  //
  // The VISUAL half — broadcasting the window to every row (except the one
  // that triggered it: its own gesture already carries the window) and the
  // shared axis — rides EVERY call: it is a scale write, not a query, and
  // keeping the stack aligned is this path's whole job. A row whose density
  // cap saturates (the deadband holds) or a load in flight (the busy guard)
  // must still show the window, or the other rows stop following the moment
  // the zooming row can no longer trigger.
  //
  // The RE-QUERY half keeps both gates: the escape test is shared (the
  // committed range belongs to the whole stack); the deadband is per row —
  // it compares the window's pixel width against THAT row's committed bucket
  // width and its own finest sample interval, so a row whose density cap
  // cannot resolve a finer window burns no query (D3) — and one plot
  // operation runs at a time (the reloadAtRange rule): a call during an
  // in-flight load, capture or seed skips its re-query, not queued — the
  // next gesture reports again (its broadcast already landed). The old
  // series stays on screen until the new one lands (loadRowsForRange
  // commits only on success), so a zoom never blanks the plot. A 2%
  // deadband keeps accidental notches and sub-pixel resizes from burning
  // queries.
  const applyZoomWindow = useCallback(
    (
      fromMs: number,
      toMs: number,
      opts: {
        /** The row whose own gesture already carries this window (the
         *  settle's triggering row) — excluded from the broadcast. */
        skipRowId?: string | null;
        /** The deadband's pixel-width source; defaults to the stack's
         *  measured width. */
        width?: number | null;
      } = {},
    ) => {
      if (rows.length === 0 || !queriedRange) return;
      const visibleSpan = toMs - fromMs;
      if (visibleSpan <= 0) return;
      // The visual half — broadcast + lens, ahead of both gates.
      for (const [id, handle] of rowHandlesRef.current) {
        if (id === opts.skipRowId) continue;
        handle?.setXWindow(fromMs, toMs);
      }
      lensBroadcastGenRef.current += 1;
      setLensWindow([fromMs, toMs]);
      // The re-query half — one plot operation at a time, and the deadband
      // needs the queried span and a measured width.
      if (busy) return;
      const queriedSpan =
        ((parseEpochUs(queriedRange.to) ?? 0) -
          (parseEpochUs(queriedRange.from) ?? 0)) /
        1000;
      if (queriedSpan <= 0) return;
      const width = opts.width ?? measuredPlotWidth();
      if (!width) return;
      const pixelWidth = visibleSpan / width;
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
      const triggering = rows.filter((row) => {
        if (escapes) return true;
        // The required width is floor-aware: a query at this window runs at
        // min(pixel width, span/finestInterval) buckets — the density floor
        // the loader applies — so its effective width never beats THIS
        // row's sample interval. Comparing the raw pixel width would
        // re-query a saturated row on every gesture for resolution the
        // data cannot carry (empty buckets, not detail). The buckets ride
        // the ref: the deadband decision reads the CURRENT committed
        // counts, not the ones at callback-creation time.
        const buckets = rowsDataRef.current[row.id]?.buckets ?? 0;
        if (buckets <= 0) return false;
        const channels = row.channelIds
          .map((id) => channelsById[id])
          .filter((c): c is PlotChannel => c !== undefined);
        const finest = finestSampleIntervalMs(channels);
        const currentWidth = queriedSpan / buckets;
        const requiredWidth =
          finest !== null ? Math.max(pixelWidth, finest) : pixelWidth;
        return 1 - requiredWidth / currentWidth > 0.02;
      });
      if (triggering.length === 0) return;
      const next: Range = plotQueryRange(fromMs, toMs);
      const gen = snapshotGenRef.current;
      const lensGen = lensBroadcastGenRef.current;
      void loadRowsForRange(triggering, next, {
        gen,
        isStale: () => snapshotGenRef.current !== gen,
        onCommit: () => {
          setQueriedRange(next);
          setSeededZoom(null);
          // A newer settle since this loader launched owns the lens now —
          // its window stays until it commits or is replaced.
          if (lensBroadcastGenRef.current === lensGen) setLensWindow(null);
        },
      });
    },
    [rows, channelsById, queriedRange, busy, measuredPlotWidth, loadRowsForRange],
  );

  // The settle report (amendment A1): a row reports the settled visible
  // window after a zoom gesture goes quiet. The triggering row already
  // carries the window (its own gesture moved it), so the broadcast skips
  // it, and the deadband reads that row's committed buckets.
  const handleZoomSettle = useCallback(
    (rowId: string, range: [number, number]) => {
      applyZoomWindow(range[0], range[1], {
        skipRowId: rowId,
        width:
          rowHandlesRef.current.get(rowId)?.getPlotWidth() ??
          measuredPlotWidth(),
      });
    },
    [applyZoomWindow, measuredPlotWidth],
  );

  // Live visual sync (CDR item 13): a wheel notch (or a drag-select release)
  // on one row carries its window upward per event; the visual half rides
  // immediately — the window lands on every OTHER row through the same direct
  // setXWindow write the settle's broadcast uses, so the stack moves together
  // DURING the gesture instead of lagging until the settle. No React state
  // per event (the no-state-per-move idiom, and the cursor precedent): the
  // lens state — and with it the axis strip — catches up at the settle, and
  // the settle's broadcast remains the idempotent catch-up for the rows. The
  // RE-QUERY half stays at the settle, unchanged.
  const handleZoomInterim = useCallback(
    (rowId: string, range: [number, number]) => {
      if (rows.length === 0) return;
      for (const [id, handle] of rowHandlesRef.current) {
        if (id === rowId) continue;
        handle?.setXWindow(range[0], range[1]);
      }
    },
    [rows],
  );

  // The run navigator (CDR item 14) rides the SAME shared zoom path: its
  // per-event writes are the interim broadcast — every row takes the
  // window live during a brush gesture (the navigator is no row, so no
  // row is skipped); its commit IS applyZoomWindow (broadcast + lens +
  // the triggering-set re-query — one path, no parallel zoom logic). The
  // lens state — and with it the axis strip and the navigator's own brush
  // — catches up at the commit, exactly like a row's gesture (item 13).
  const handleNavigatorInterim = useCallback(
    (range: [number, number]) => {
      if (rows.length === 0) return;
      for (const [, handle] of rowHandlesRef.current) {
        handle?.setXWindow(range[0], range[1]);
      }
    },
    [rows],
  );

  const handleNavigatorCommit = useCallback(
    (range: [number, number]) => {
      applyZoomWindow(range[0], range[1], { width: measuredPlotWidth() });
    },
    [applyZoomWindow, measuredPlotWidth],
  );

  // The stack's current visible window (epoch ms) — after the lens
  // broadcast every row shares it, so the first registered row speaks for
  // the stack (the reloadAtRange idiom). Null before any plot exists.
  const currentVisibleWindow = useCallback((): [number, number] | null => {
    for (const handle of rowHandlesRef.current.values()) {
      const visible = handle?.getVisibleXRange() ?? null;
      if (visible) return visible;
    }
    return null;
  }, []);

  // The CDR item 8 zoom action — the toolbar buttons AND the hotkeys call
  // this one path. It computes the next window through the shared zoom math
  // (×2 about the window centre, or about the cursor for the cursor-centred
  // action — falling back to the window centre with no cursor), then applies
  // it through the lens/settle path (broadcast + triggering-set re-query).
  // The clamps ride the wheel's: a 10ms floor; zooming all the way out
  // returns to the full-run overview. The visual half lands even mid-load
  // (the busy guard skips only the re-query), as on every settle.
  const zoomBy = useCallback(
    (factor: number, anchorAtCursor: boolean) => {
      if (rows.length === 0) return;
      const current = currentVisibleWindow();
      const clamp = fullRunBounds(flatChannels);
      if (!current || !clamp) return;
      const [lo, hi] = current;
      let anchor = (lo + hi) / 2;
      let pct = 0.5;
      if (anchorAtCursor && pointerTime !== null && hi > lo) {
        anchor = pointerTime;
        pct = Math.min(1, Math.max(0, (pointerTime - lo) / (hi - lo)));
      }
      const [from, to] = zoomedWindow(
        current,
        factor,
        anchor,
        pct,
        clamp[0],
        clamp[1],
      );
      applyZoomWindow(from, to, { width: measuredPlotWidth() });
    },
    [
      rows,
      flatChannels,
      pointerTime,
      currentVisibleWindow,
      applyZoomWindow,
      measuredPlotWidth,
    ],
  );

  const zoomIn = useCallback(() => zoomBy(0.5, false), [zoomBy]);
  const zoomOut = useCallback(() => zoomBy(2, false), [zoomBy]);
  // 'c'/'C' — Zoom Cursor (CDR item 10): ×2 centred on the CURSOR time
  // (the dual cursor, item 5); with no cursor it falls back to
  // window-centred (zoomBy's anchor rule).
  const zoomAtCursor = useCallback(() => zoomBy(0.5, true), [zoomBy]);

  // "Zoom to Fit" returns to the FULL-RUN overview (amendment A1; CDR item
  // 8 renames "Reset zoom" — same behavior): the lens snaps to the union of
  // the channels' bounds — broadcast to every row at once through the shared
  // lens/settle path — and the query refetches at that range, so lens and
  // data agree once the background load lands. A session already querying
  // the full run gets the lens reset only (the deadband holds — no wasted
  // query).
  const zoomToFit = useCallback(() => {
    const full = fullRunBounds(flatChannels);
    if (rows.length === 0 || !full) return;
    applyZoomWindow(full[0], full[1], { width: measuredPlotWidth() });
  }, [rows, flatChannels, applyZoomWindow, measuredPlotWidth]);

  // The CDR item 10 hotkeys — QuestaSim's zoom toolbar mapped onto what
  // the app has: f/F Zoom to Fit, i/I/+ Zoom In ×2, o/O/- Zoom Out ×2,
  // c/C cursor-centred in. They dispatch into the SAME shared zoom
  // actions as the toolbar buttons (item 8's one path — no parallel zoom
  // logic). Firing scope (the register's at-risk call): focus NOT in a
  // text input/textarea/select/contentEditable and no dialog open — tree
  // and inspector focus included (all adopted shortcuts are non-
  // destructive view ops; the tree's own keys are untouched, and its
  // filter is a text input, so typing there never fires them). Bare keys
  // only: a modifier combination belongs to the browser (Cmd+F finds, it
  // does not fit). The listener reads the latest actions through a ref —
  // the effect itself stays mounted for the page's life, and the actions'
  // identities (pointerTime among them) ride the ref.
  const zoomActionsRef = useRef({
    zoomIn,
    zoomOut,
    zoomToFit,
    zoomAtCursor,
  });
  zoomActionsRef.current = { zoomIn, zoomOut, zoomToFit, zoomAtCursor };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }
      if (
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }
      const actions = zoomActionsRef.current;
      switch (event.key) {
        case 'f':
        case 'F':
          actions.zoomToFit();
          break;
        case 'i':
        case 'I':
        case '+':
          actions.zoomIn();
          break;
        case 'o':
        case 'O':
        case '-':
          actions.zoomOut();
          break;
        case 'c':
        case 'C':
          actions.zoomAtCursor();
          break;
        default:
          return; // not a shortcut — the tree's keys and the browser keep it
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  //
  // Snapshot capture (plot-link, D7 one-click)
  //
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
      // busy covers the CR-2-2 window: a query, the capture, or the seed
      // transition owns the plot state — capturing mid-seed would freeze
      // whatever half-committed state is on screen.
      busy ||
      rows.length === 0 ||
      !queriedRange ||
      // A row still erroring is not a settled definition — the flat plot's
      // status check excluded 'error' the same way.
      !rows.every((r) => rowsData[r.id]?.status === 'ok') ||
      // The flat set past the server's snapshot cap would fail at query
      // time; the disabled control already guards this, and the handler
      // mirror keeps a non-button caller from minting a doomed capture.
      overCaptureCap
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
      // Every row shares the lens after the broadcast, so the first row
      // reporting a zoom window speaks for the stack.
      let zoom: [number, number] | null = null;
      for (const handle of rowHandlesRef.current.values()) {
        zoom = handle?.getZoomedXRange() ?? null;
        if (zoom) break;
      }
      // The zoom window rides the same minimum-span clamp as a query
      // range: a lens deeper than the storage floor would otherwise
      // capture as a zero-width window.
      const zr =
        zoom && Number.isFinite(zoom[0]) && Number.isFinite(zoom[1])
          ? plotQueryRange(zoom[0], zoom[1])
          : null;
      // One bucket count for the whole snapshot: when every loaded row
      // committed the SAME count — the single-query and seeded-session
      // cases — that is what the session actually queried, so the
      // definition cites it (a re-capture of an untouched seeded session
      // keeps the stored resolution). Diverging per-row density caps leave
      // no single truth: derive the flat set's count instead —
      // deterministic from the channel list and the range.
      const committed = [
        ...new Set(
          rows.flatMap((r) => {
            const d = rowsData[r.id];
            return d && d.series !== null && d.buckets > 0
              ? [d.buckets]
              : [];
          }),
        ),
      ];
      const input = {
        // The flat plotted set in row order — the snapshot contract is one
        // channel list, one range, one bucket count (D8: replay seeds one
        // overlay row over it).
        channelIds: flattenRows(rows),
        from: queriedRange.from,
        to: queriedRange.to,
        buckets:
          committed.length === 1
            ? committed[0]
            : densityCappedBuckets(
                flatChannels,
                queriedRange,
                measuredPlotWidth() ?? DEFAULT_BUCKETS,
              ),
        // The flat derivation is the legacy snapshot rule: deterministic,
        // but a slow row's replayed trace can gap where its own row
        // rendered connected — the single-count contract (D8) leaves no
        // better option this slice.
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
      // zoom change (D7's non-mutating capture). The user stays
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
    busy,
    rows,
    rowsData,
    queriedRange,
    flatChannels,
    overCaptureCap,
    measuredPlotWidth,
    announce,
  ]);

  // D10: a failed row's Retry re-queries JUST that row at the committed
  // range — one row, no fan-out; the other rows' data never rides a failed
  // row's recovery. The loader's start clears the row's error, so the strip
  // gives way to the row's own loading state.
  const retryRow = useCallback(
    (rowId: string) => {
      if (busy) {
        announcePlotNotice(PLOT_BUSY_NOTICE);
        return;
      }
      const row = rows.find((r) => r.id === rowId);
      if (!row || !queriedRange) return;
      const gen = snapshotGenRef.current;
      void loadRowsForRange([row], queriedRange, {
        gen,
        isStale: () => snapshotGenRef.current !== gen,
      });
    },
    [rows, queriedRange, busy, loadRowsForRange, announcePlotNotice],
  );

  //
  // Drag to plot (design D9: pointer events, not HTML5 DnD)
  //
  const [dropActive, setDropActive] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  // The row under the dragged channel — the stack's drop highlight, and the
  // drop's target row (null = empty plot space: the batch starts its own
  // row(s)).
  const [hoverRowId, setHoverRowId] = useState<string | null>(null);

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

  // The row under the pointer, hit-tested through the plot pane's
  // [data-row-id] surfaces — the same attribute RowStack's own reorder
  // gesture reads. Scoped to the pane: a [data-row-id] surface outside it
  // must never become a drop target. Stable: it reads only the live DOM.
  const hitRow = useCallback((x: number, y: number): string | null => {
    for (const el of plotPanelRef.current?.querySelectorAll<HTMLElement>(
      '[data-row-id]',
    ) ?? []) {
      const rect = el.getBoundingClientRect();
      if (
        rect.height > 0 &&
        x >= rect.left &&
        x <= rect.right &&
        y >= rect.top &&
        y <= rect.bottom
      ) {
        return el.dataset.rowId ?? null;
      }
    }
    return null;
  }, []);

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
        // The highlight follows the pointer across the stack's rows; the
        // dragged set drops as ONE batch onto the row under it.
        const hit = over ? hitRow(moveEvent.clientX, moveEvent.clientY) : null;
        setHoverRowId((prev) => (prev === hit ? prev : hit));
      };
      const finish = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        cleanup();
        document.body.style.cursor = '';
        setDropActive(false);
        setDropHover(false);
        setHoverRowId(null);
        if (active && overPlotPanel(upEvent.clientX, upEvent.clientY)) {
          addChannels(channels, hitRow(upEvent.clientX, upEvent.clientY));
        }
      };
      const cancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        // The browser took the gesture over: abort, never plot.
        cleanup();
        document.body.style.cursor = '';
        setDropActive(false);
        setDropHover(false);
        setHoverRowId(null);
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
    [addChannels, hitRow],
  );

  //
  // Inspector
  //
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

  //
  // Splitters
  //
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

  //
  // Derived plot data
  //
  // The plotted set is the flat row list — the inspector's Add/Remove
  // affordance keys on it. The row legends carry the names now; the chips
  // (and their labels) are gone with the flat plot.
  const plottedIds = useMemo(() => new Set(flattenRows(rows)), [rows]);

  // The shared axis (D5) speaks the settled lens; without one, the
  // committed queried range — the axis appears as soon as a row has data.
  const axisRange = useMemo<[number, number] | null>(() => {
    if (lensWindow) return lensWindow;
    if (!queriedRange) return null;
    const from = parseEpochUs(queriedRange.from);
    const to = parseEpochUs(queriedRange.to);
    if (from === null || to === null) return null;
    return [from / 1000, to / 1000];
  }, [lensWindow, queriedRange]);

  //
  // Tag wiring (annotations design D4/D5)
  //

  // The active tag map: the frozen set (grouped by run) in a seeded
  // session, the live feeds otherwise. One derivation both the overlays
  // and the inspector read — the replay applies the same visibility rules
  // to the frozen set (D5), so the two paths share every downstream
  // surface.
  const activeTagsByRun = useMemo(() => {
    if (frozenTags === null) return tagsByRun;
    const map: Record<string, Tag[]> = {};
    for (const tag of frozenTags) {
      (map[tag.runId] ??= []).push(tag);
    }
    return map;
  }, [frozenTags, tagsByRun]);

  // The run the inspector shows tags for: the selected run, or the
  // selected channel's run (design D4: the Tags section speaks for the
  // selected run's run).
  const inspectorRunId =
    selection?.kind === 'run'
      ? selection.id
      : selection?.kind === 'channel'
        ? selection.channel.runId
        : null;

  // A run the replay never captured has no tag feed (the feeds stay
  // paused — D3's freeze letter): the Tags section says so instead of the
  // misleading "No tags yet." (CR-ann-7).
  const inspectorTagsUnavailable =
    frozenTags !== null &&
    inspectorRunId !== null &&
    !frozenRunIds.has(inspectorRunId);

  //
  // Review offenses (amendment A3): the inspected run's review offenses,
  // merged with the SAME mergeOffenses the board's chips call, driving both
  // the inspector's Offenses section and the lane bands. Toggle and clear
  // are session view state (sessionStorage, the provenance-dismissal idiom)
  // — clearing hides a band, it never mutates the recorded check.
  //

  // The inspected run's reviews and their offense anchors. Paused while no
  // run is inspected; a single fetch per inspected run (no polling — the
  // offenses are recorded history, not a live feed).
  const [offensesState] = useQuery({
    query: runReviewOffensesQuery,
    variables: { runId: inspectorRunId ?? '' },
    pause: inspectorRunId === null,
  });

  // The run's merged offense spans: each check's anchors merge through the
  // board chips' mergeOffenses (so the list and the chips can never
  // disagree), each span carrying its check's provenance and the run.
  const offenseSpans = useMemo<readonly OffenseSpanView[]>(() => {
    if (inspectorRunId === null) return [];
    const reviews = offensesState.data?.reviews;
    if (reviews === undefined) return [];
    return mergeReviewOffenses(reviews, inspectorRunId);
  }, [inspectorRunId, offensesState.data]);

  // The session view state for the inspected run: the cleared span keys and
  // the show/hide-all toggle. Loaded when the inspected run changes; the
  // runId guard below keeps a run transition from briefly showing the wrong
  // run's state.
  const [offenseSession, setOffenseSession] = useState<{
    runId: string;
    cleared: Set<string>;
    bandsHidden: boolean;
  } | null>(null);
  useEffect(() => {
    if (inspectorRunId === null) {
      setOffenseSession(null);
      return;
    }
    setOffenseSession({
      runId: inspectorRunId,
      cleared: loadClearedSpans(inspectorRunId),
      bandsHidden: loadBandsHidden(inspectorRunId),
    });
  }, [inspectorRunId]);

  const offenseCleared =
    offenseSession !== null && offenseSession.runId === inspectorRunId
      ? offenseSession.cleared
      : NO_OFFENSES_CLEARED;
  const offenseBandsHidden =
    offenseSession !== null && offenseSession.runId === inspectorRunId
      ? offenseSession.bandsHidden
      : false;

  // The bands the lanes draw: every span except the cleared ones, and none
  // at all while the section toggle hides them. The inspector's list shows
  // all spans (cleared ones dimmed) — the list is the authoritative
  // surface, the bands only its picture.
  const rowOffenseSpans = useMemo<readonly OffenseSpanView[]>(() => {
    if (offenseBandsHidden) return [];
    if (offenseCleared.size === 0) return offenseSpans;
    return offenseSpans.filter((s) => !offenseCleared.has(offenseSpanKey(s)));
  }, [offenseSpans, offenseBandsHidden, offenseCleared]);

  // The session base the handlers mutate: the loaded state for the
  // inspected run, or a fresh default when it has not loaded yet (the
  // section renders only once offenses resolve, by which time the load
  // effect has run — the fallback keeps the handlers total). A mutable copy
  // (the cleared set cloned) so a handler never mutates state in place.
  const offenseSessionBase = useCallback(() => {
    if (
      offenseSession !== null &&
      offenseSession.runId === inspectorRunId &&
      inspectorRunId !== null
    ) {
      return {
        runId: inspectorRunId,
        cleared: new Set(offenseSession.cleared),
        bandsHidden: offenseSession.bandsHidden,
      };
    }
    if (inspectorRunId === null) return null;
    return {
      runId: inspectorRunId,
      cleared: new Set<string>(),
      bandsHidden: false,
    };
  }, [offenseSession, inspectorRunId]);

  const handleToggleOffenseBands = useCallback(() => {
    if (inspectorRunId === null) return;
    const base = offenseSessionBase();
    if (base === null) return;
    const bandsHidden = !base.bandsHidden;
    setOffenseSession({ ...base, bandsHidden });
    saveBandsHidden(inspectorRunId, bandsHidden);
  }, [inspectorRunId, offenseSessionBase]);

  const handleClearOffenseSpan = useCallback(
    (span: OffenseSpanView) => {
      if (inspectorRunId === null) return;
      const base = offenseSessionBase();
      if (base === null) return;
      base.cleared.add(offenseSpanKey(span));
      setOffenseSession(base);
      saveClearedSpans(inspectorRunId, base.cleared);
    },
    [inspectorRunId, offenseSessionBase],
  );

  const handleRestoreOffenseSpan = useCallback(
    (span: OffenseSpanView) => {
      if (inspectorRunId === null) return;
      const base = offenseSessionBase();
      if (base === null) return;
      base.cleared.delete(offenseSpanKey(span));
      setOffenseSession(base);
      saveClearedSpans(inspectorRunId, base.cleared);
    },
    [inspectorRunId, offenseSessionBase],
  );

  const handleRestoreAllOffenses = useCallback(() => {
    if (inspectorRunId === null) return;
    const base = offenseSessionBase();
    if (base === null) return;
    base.cleared = new Set();
    setOffenseSession(base);
    saveClearedSpans(inspectorRunId, base.cleared);
  }, [inspectorRunId, offenseSessionBase]);

  // The feed set: every plotted run plus the inspected run (the
  // inspector shows tags for a run that may not be plotted). One
  // subscription per run, shared by every surface that needs it.
  const feedRunIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of rows) {
      for (const id of row.channelIds) {
        const channel = channelsById[id];
        if (channel) ids.add(channel.runId);
      }
    }
    if (inspectorRunId !== null) ids.add(inspectorRunId);
    return [...ids];
  }, [rows, channelsById, inspectorRunId]);

  // The feeds' report-up sink (content-deduped — see sameTagList).
  const handleFeedTags = useCallback((runId: string, tags: Tag[]) => {
    setTagsByRun((prev) => {
      const existing = prev[runId];
      if (existing !== undefined && sameTagList(existing, tags)) return prev;
      return { ...prev, [runId]: tags };
    });
  }, []);

  const bumpTagsRevision = useCallback(() => {
    setTagsRevision((prev) => prev + 1);
  }, []);

  // A placement gesture resolved (design D4): the form opens with the
  // gesture's anchor, the row's run, and the row's channels for the
  // picker. A row is single-run in practice; a multi-run row anchors on
  // its first channel's run (the tag is run-scoped — the anchor's row
  // carries the run it belongs to).
  const handlePlaceTag = useCallback(
    (rowId: string, anchor: { startMs: number; endMs: number | null }) => {
      const row = rows.find((r) => r.id === rowId);
      if (!row) return;
      const chans = row.channelIds
        .map((id) => channelsById[id])
        .filter((c): c is PlotChannel => c !== undefined);
      const runId = chans[0]?.runId;
      if (runId === undefined) return;
      setTagForm({
        editing: null,
        anchor,
        runId,
        channels: chans.map((c) => ({ id: c.id, name: c.name })),
      });
    },
    [rows, channelsById],
  );

  // The marker path: select only (the marker is visible by definition —
  // no jump; the popover rides the overlay).
  const handleSelectTag = useCallback((tag: Tag) => {
    setSelectedTagId(tag.id);
  }, []);

  // The list path (design D4 / REQ-ann.view): select AND bring the anchor
  // into view — the shared lens jumps to a window centred on the anchor at
  // the current span, riding the navigator's jump semantics: the span-
  // preserving clamp against the full-run bounds (CR-ann-2 — an edge-
  // anchored tag clamps at the run's edge instead of the window escaping
  // it), through the ONE shared zoom path.
  const handleJumpToTag = useCallback(
    (tag: Tag) => {
      setSelectedTagId(tag.id);
      const anchorUs = parseEpochUs(tag.start);
      if (anchorUs === null || axisRange === null) return;
      const anchor = anchorUs / 1000;
      const full = fullRunBounds(flatChannels);
      let from: number;
      let to: number;
      if (full === null) {
        // No channel vouches for bounds: nothing to clamp against — the
        // centre-on-anchor window stands as-is.
        const span = axisRange[1] - axisRange[0];
        from = anchor - span / 2;
        to = anchor + span / 2;
      } else {
        [from, to] = jumpedWindow(axisRange, anchor, full);
      }
      applyZoomWindow(from, to, {
        width: measuredPlotWidth(),
      });
    },
    [axisRange, applyZoomWindow, measuredPlotWidth, flatChannels],
  );

  // Edit (design D6): the same form, prefilled; the picker shows the
  // link disabled (immutable after placement — D2's update surface).
  const handleEditTag = useCallback(
    (tag: Tag) => {
      setTagForm({
        editing: tag,
        anchor: null,
        runId: tag.runId,
        channels: tagChannelsForEdit(tag, rows, channelsById),
      });
    },
    [rows, channelsById],
  );

  const handleDeleteTag = useCallback((tag: Tag) => {
    setDeleteTag(tag);
  }, []);

  const handleTagFormSaved = useCallback(() => {
    setTagForm(null);
    bumpTagsRevision();
  }, [bumpTagsRevision]);

  const handleTagDeleted = useCallback(() => {
    const deleted = deleteTag;
    setDeleteTag(null);
    if (deleted !== null) {
      setSelectedTagId((selected) => (selected === deleted.id ? null : selected));
    }
    bumpTagsRevision();
  }, [deleteTag, bumpTagsRevision]);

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
            {/* The zoom group (LEFT): view/navigation controls. The buttons
                ride the ONE shared lens/settle path — the same broadcast +
                triggering-set re-query the wheel/drag settle rides (CDR
                item 8: no parallel zoom logic). */}
            <Button
              variant="outline"
              size="sm"
              onClick={zoomIn}
              disabled={rows.length === 0}
            >
              <MagnifyingGlassPlusIcon
                aria-hidden="true"
                data-icon="inline-start"
              />
              Zoom In
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={zoomOut}
              disabled={rows.length === 0}
            >
              <MagnifyingGlassMinusIcon
                aria-hidden="true"
                data-icon="inline-start"
              />
              Zoom Out
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={zoomToFit}
              disabled={rows.length === 0}
            >
              <ArrowsOutIcon aria-hidden="true" data-icon="inline-start" />
              Zoom to Fit
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={reloadAtRange}
              disabled={rows.length === 0 || busy}
            >
              {rowsLoading ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <ArrowClockwiseIcon
                  aria-hidden="true"
                  data-icon="inline-start"
                />
              )}
              Refresh
            </Button>
            {/* The annotate toggle: the tag-mode MODE (design D4) — one
                switch for the whole stack; the placement gestures stay
                on the row canvases. Hidden in replay: the frozen set
                renders, placement does not (REQ-ann.snapshot). */}
            {frozenTags === null && (
              <Button
                variant="outline"
                size="sm"
                aria-pressed={tagMode}
                title={
                  tagMode
                    ? 'Tag mode on: click places a point tag, drag places a span'
                    : 'Turn on tag mode: click places a point tag, drag places a span'
                }
                className={
                  tagMode
                    ? 'bg-accent text-accent-foreground hover:bg-accent/80'
                    : undefined
                }
                disabled={rows.length === 0}
                onClick={() => setTagMode((prev) => !prev)}
              >
                <FlagIcon
                  aria-hidden="true"
                  data-icon="inline-start"
                  weight={tagMode ? 'fill' : 'regular'}
                />
                Annotate
              </Button>
            )}
            {/* Snapshot (RIGHT): the capture/output action — view/navigation
                controls on the left, the output action right-aligned. It
                survives the narrow-viewport reflow (the toolbar wraps; the
                button stays in the flow). */}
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
                className="ml-auto"
                onClick={() => void capturePlot()}
                disabled={
                  busy ||
                  rows.length === 0 ||
                  !rows.every((r) => rowsData[r.id]?.status === 'ok') ||
                  overCaptureCap
                }
                title={
                  overCaptureCap
                    ? `A snapshot holds at most ${ROW_CHANNEL_CAP} channels`
                    : undefined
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

          {jumpProvenance !== null && !provenanceDismissed && (
            // The provenance line (A2's D2 frame): where the jump came
            // from, dismissible; the dismissal is session-scoped.
            <div className="mx-2 mt-2 flex shrink-0 items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-2 py-1 text-xs">
              <span className="min-w-0 truncate text-primary">
                jumped from review check “{jumpProvenance}”
              </span>
              <button
                type="button"
                aria-label="Dismiss jump provenance"
                onClick={dismissJumpProvenance}
                className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <XIcon className="size-3" aria-hidden="true" />
              </button>
            </div>
          )}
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
          {/* A failed SEED's loud failure: the seed's row rolls back to
              empty (CR-3-5), and with the row goes its error strip — this
              session-level callout names the problem until the next query
              start or removal clears it. */}
          {seedError && (
            <Alert variant="destructive" className="mx-2 mt-2 shrink-0">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription>{seedError}</AlertDescription>
            </Alert>
          )}
          {/* The plot-notice surface (TW-G1): the cap rejection, the
              failed-add reason, and the busy guard — visible reasons on the
              seedError pattern, alongside the sr-only announcements (visible
              AND announced). The next query start or removal clears it. */}
          {plotNotice && (
            <Alert variant="destructive" className="mx-2 mt-2 shrink-0">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription>{plotNotice}</AlertDescription>
            </Alert>
          )}
          {/* Round 6: no snapshot-specific chrome in the seeded view —
              the recipient's session is indistinguishable from a
              self-built one; the URL is the only provenance. The capture
              popover (above) is the only snapshot UI. */}

          {/* No info header: the row legends carry the names, the hover
              readout carries the timestamp and values, the shared axis
              carries the range, and the capture mutation carries the
              frozen triple — a header would only repeat them. */}
          <figure className="m-0 flex min-h-0 flex-1 flex-col">
            <RowStack
              rows={rows}
              channelsById={channelsById}
              rowsData={rowsData}
              expandedId={expandedId}
              pointerTime={pointerTime}
              sourceRowId={sourceRowId}
              busy={busy}
              dropActive={dropActive}
              dropHover={dropHover}
              hoverRowId={hoverRowId}
              initialDateWindow={seededZoom}
              newRowWindows={newRowWindows}
              marksByRow={marksByRow ?? undefined}
              offenseSpans={rowOffenseSpans}
              axisRange={axisRange}
              onNavigatorInterim={handleNavigatorInterim}
              onNavigatorCommit={handleNavigatorCommit}
              onCursor={handleCursor}
              onToggleExpand={toggleRowExpand}
              onRemoveRow={removeRow}
              onZoomSettle={handleZoomSettle}
              onZoomInterim={handleZoomInterim}
              onRetryRow={retryRow}
              onToggleChannel={toggleChannelCollapse}
              onExpandAllChannels={expandAllChannels}
              onToggleRowFold={toggleRowFold}
              registerHandle={registerHandle}
              onReorder={handleReorder}
              tagsByRun={activeTagsByRun}
              selectedTagId={selectedTagId}
              canTag={frozenTags === null}
              tagMode={tagMode}
              onPlaceTag={handlePlaceTag}
              onSelectTag={handleSelectTag}
              onEditTag={handleEditTag}
              onDeleteTag={handleDeleteTag}
            />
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
          tags={inspectorRunId !== null ? activeTagsByRun[inspectorRunId] ?? [] : []}
          selectedTagId={selectedTagId}
          onJumpToTag={handleJumpToTag}
          onEditTag={handleEditTag}
          onDeleteTag={handleDeleteTag}
          tagsReadOnly={frozenTags !== null}
          tagsUnavailable={inspectorTagsUnavailable}
          offenses={
            inspectorRunId !== null && offenseSpans.length > 0
              ? {
                  spans: offenseSpans,
                  clearedKeys: offenseCleared,
                  bandsHidden: offenseBandsHidden,
                  onToggleBands: handleToggleOffenseBands,
                  onClearSpan: handleClearOffenseSpan,
                  onRestoreSpan: handleRestoreOffenseSpan,
                  onRestoreAll: handleRestoreAllOffenses,
                }
              : null
          }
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

      {/* The tag feeds (annotations design D2): one annotations
          subscription per run that needs tags — the plotted runs plus the
          inspected run. Paused in replay: the frozen set replaces the
          live table entirely (REQ-ann.snapshot — a seeded session never
          queries live tags). A failed feed surfaces through the
          plot-notice idiom instead of reading as an empty set (CR-ann-3). */}
      {feedRunIds.map((runId) => (
        <RunTagFeed
          key={runId}
          runId={runId}
          paused={frozenTags !== null}
          revision={tagsRevision}
          onTags={handleFeedTags}
          onError={announcePlotNotice}
        />
      ))}

      {/* The placement/edit form (design D4/D6): one dialog for both
          modes — the payload carries the mode, the gesture's anchor, and
          the picker's channels. The server's rejections surface in the
          form's error line AND the plot-notice idiom announces them. */}
      <TagFormDialog
        open={tagForm !== null}
        onOpenChange={(open) => {
          if (!open) setTagForm(null);
        }}
        editing={tagForm?.editing ?? null}
        anchor={tagForm?.anchor ?? null}
        runId={tagForm?.runId ?? ''}
        channels={tagForm?.channels ?? []}
        onSaved={handleTagFormSaved}
        onNotice={announcePlotNotice}
      />

      {/* The deletion confirmation (design D6 / REQ-ann.manage): the
          destructive idiom, permanent. */}
      <TagDeleteDialog
        tag={deleteTag}
        onClose={() => setDeleteTag(null)}
        onDeleted={handleTagDeleted}
        onNotice={announcePlotNotice}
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
