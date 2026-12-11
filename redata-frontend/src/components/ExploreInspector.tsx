import { Fragment, useEffect, useRef } from 'react';
import { useQuery } from 'urql';
import { Link } from 'react-router';
import {
  ArrowRightIcon,
  CaretRightIcon,
  CheckIcon,
  PencilSimpleIcon,
  PlusIcon,
  SidebarIcon,
  TrashIcon,
  WarningOctagonIcon,
  XIcon,
} from '@phosphor-icons/react';
import { ingestJobsQuery, runChannelsQuery, runQuery } from '@/api/operations';
import { formatUtcRange, type PlotChannel } from '@/api/timeseries';
import { formatSpanDuration, formatTagStamp, type Tag } from '@/api/tags';
import {
  offenseSpanKey,
  offenseSpanLabel,
  type OffenseSpanView,
} from '@/api/offenses';
import type { TreeSelection } from '@/components/ChannelTree';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/**
 * The inspected run's review offenses (amendment A3): the merged spans
 * (the same mergeOffenses output the board's chips use), the session's
 * cleared span keys, the show/hide-all toggle, and the handlers. Null when
 * the inspected run has no review offenses (the section stays hidden).
 */
export interface OffensesView {
  spans: readonly OffenseSpanView[];
  clearedKeys: ReadonlySet<string>;
  bandsHidden: boolean;
  onToggleBands: () => void;
  onClearSpan: (span: OffenseSpanView) => void;
  onRestoreSpan: (span: OffenseSpanView) => void;
  onRestoreAll: () => void;
}

interface ExploreInspectorProps {
  /** False while collapsed — the panel stays mounted (hidden) so the
   *  toggles' aria-controls reference stays valid. */
  open: boolean;
  width: number;
  selection: TreeSelection | null;
  plottedIds: ReadonlySet<string>;
  onAddToPlot: (channel: PlotChannel) => void;
  onRemoveFromPlot: (id: string) => void;
  onToggleCollapsed: () => void;
  /**
   * The selected run's tags (annotations design D4: the inspector's Tags
   * section) — live, or the snapshot's frozen set in a replay session.
   * Explore owns the fetch (one query per run wherever it is needed) and
   * passes the set for the current selection's run.
   */
  tags: Tag[];
  /** The tag selected on the plot (a marker click): the list scrolls to
   *  its entry. Null when nothing is selected. */
  selectedTagId: string | null;
  /** A list entry was selected: select it AND bring its anchor into view
   *  (the shared lens jumps to a window centred on the anchor at the
   *  current span — REQ-ann.view's "bring into view"). */
  onJumpToTag: (tag: Tag) => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
  /** Snapshot replay: the frozen set renders, management stays off (a
   *  tag created in a replay session would violate the freeze —
   *  REQ-ann.snapshot). */
  tagsReadOnly: boolean;
  /** True when the inspected run has no tag feed because the session is a
   *  replay and the run is not one of the captured runs (annotations
   *  design D3, CR-ann-7): the Tags section says so instead of the
   *  misleading "No tags yet." */
  tagsUnavailable: boolean;
  /** The inspected run's review offenses (amendment A3), or null when the
   *  run has none — the Offenses section renders only when present. */
  offenses: OffensesView | null;
}

/**
 * The selection-driven property sheet (US-ts.inspect): a run's metadata +
 * telemetry summary, or a channel's details with its plot action. Load
 * failures render as an alert callout inside the panel — tree and plot are
 * unaffected.
 */
export function ExploreInspector({
  open,
  width,
  selection,
  plottedIds,
  onAddToPlot,
  onRemoveFromPlot,
  onToggleCollapsed,
  tags,
  selectedTagId,
  onJumpToTag,
  onEditTag,
  onDeleteTag,
  tagsReadOnly,
  tagsUnavailable,
  offenses,
}: ExploreInspectorProps) {
  return (
    <aside
      id="explore-inspector"
      aria-label="Inspector"
      className={cn(
        'min-h-0 min-w-0 shrink-0 flex-col border-l',
        open ? 'flex' : 'hidden',
      )}
      style={{ width }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-2 py-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          Inspector
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Collapse inspector"
          aria-expanded={open}
          aria-controls="explore-inspector"
          onClick={onToggleCollapsed}
        >
          <CaretRightIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-stable p-3">
        {selection === null ? (
          <p className="text-sm text-muted-foreground">
            Select a run or channel to inspect.
          </p>
        ) : selection.kind === 'run' ? (
          <RunInspector
            runId={selection.id}
            tags={tags}
            selectedTagId={selectedTagId}
            onJumpToTag={onJumpToTag}
            onEditTag={onEditTag}
            onDeleteTag={onDeleteTag}
            tagsReadOnly={tagsReadOnly}
            tagsUnavailable={tagsUnavailable}
            offenses={offenses}
          />
        ) : (
          <ChannelInspector
            channel={selection.channel}
            plotted={plottedIds.has(selection.channel.id)}
            onAdd={() => onAddToPlot(selection.channel)}
            onRemove={() => onRemoveFromPlot(selection.channel.id)}
            tags={tags}
            selectedTagId={selectedTagId}
            onJumpToTag={onJumpToTag}
            onEditTag={onEditTag}
            onDeleteTag={onDeleteTag}
            tagsReadOnly={tagsReadOnly}
            tagsUnavailable={tagsUnavailable}
            offenses={offenses}
          />
        )}
      </div>
    </aside>
  );
}

/** Rail shown while the inspector is collapsed (re-opens the panel). */
export function InspectorRail({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="flex w-9 shrink-0 flex-col items-center border-l py-2">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Open inspector"
        aria-expanded={false}
        aria-controls="explore-inspector"
        onClick={onOpen}
      >
        <SidebarIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

function RunInspector({
  runId,
  tags,
  selectedTagId,
  onJumpToTag,
  onEditTag,
  onDeleteTag,
  tagsReadOnly,
  tagsUnavailable,
  offenses,
}: {
  runId: string;
  tags: Tag[];
  selectedTagId: string | null;
  onJumpToTag: (tag: Tag) => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
  tagsReadOnly: boolean;
  tagsUnavailable: boolean;
  offenses: OffensesView | null;
}) {
  const [runState] = useQuery({ query: runQuery, variables: { id: runId } });
  const [channelsState] = useQuery({
    query: runChannelsQuery,
    variables: { runId },
  });
  // Single fetch, not polled — the live job watch belongs to RunInfo
  // (US-ts.inspect's telemetry summary only needs the latest status).
  const [jobsState] = useQuery({
    query: ingestJobsQuery,
    variables: { runId },
  });

  if (runState.fetching || channelsState.fetching || jobsState.fetching) {
    return (
      <div className="flex justify-center py-4">
        <Spinner className="size-4" />
      </div>
    );
  }
  const error = runState.error ?? channelsState.error ?? jobsState.error;
  if (error) {
    return (
      <Alert variant="destructive">
        <WarningOctagonIcon aria-hidden="true" />
        <AlertDescription>{error.message}</AlertDescription>
      </Alert>
    );
  }

  const run = runState.data?.run;
  if (!run) {
    return <p className="text-sm text-muted-foreground">Run not found.</p>;
  }
  const channels = channelsState.data?.runChannels ?? [];
  const jobs = jobsState.data?.ingestJobs ?? [];

  // Telemetry summary: channel count, overall time range, latest ingest.
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = Number.NEGATIVE_INFINITY;
  for (const c of channels) {
    if (c.tsMin) minTs = Math.min(minTs, Date.parse(c.tsMin));
    if (c.tsMax) maxTs = Math.max(maxTs, Date.parse(c.tsMax));
  }
  const range =
    Number.isFinite(minTs) && Number.isFinite(maxTs) && maxTs >= minTs
      ? formatUtcRange(
          new Date(minTs).toISOString(),
          new Date(maxTs).toISOString(),
        )
      : '—';
  const latestJob = jobs.reduce<(typeof jobs)[number] | null>((latest, job) => {
    if (!latest) return job;
    return Date.parse(job.updatedAt) >= Date.parse(latest.updatedAt)
      ? job
      : latest;
  }, null);

  return (
    <>
      <h2 className="text-base font-semibold tracking-tight">{run.name}</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {run.system ? `System: ${run.system.name}` : 'No system'}
        {' · '}Created {new Date(run.createdAt).toLocaleString()}
        {' · '}Updated {new Date(run.updatedAt).toLocaleString()}
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        {channels.length} {channels.length === 1 ? 'channel' : 'channels'} ·{' '}
        {range}
        {latestJob
          ? ` · latest ingest: ${latestJob.status}`
          : jobs.length === 0
            ? ' · no ingest jobs yet'
            : ''}
      </p>
      <Link
        to={`/run/${run.id}`}
        className="mt-3 inline-flex items-center gap-1 text-sm text-link hover:underline"
      >
        Open run page
        <ArrowRightIcon aria-hidden="true" className="size-3" />
      </Link>
      {run.properties.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-medium text-muted-foreground">
            Properties
          </h3>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            {run.properties.map((property) => (
              <Fragment key={property.id}>
                <dt className="text-muted-foreground">{property.name}</dt>
                <dd className="truncate">{property.value}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      )}
      <TagsSection
        tags={tags}
        selectedTagId={selectedTagId}
        onJumpToTag={onJumpToTag}
        onEditTag={onEditTag}
        onDeleteTag={onDeleteTag}
        readOnly={tagsReadOnly}
        unavailable={tagsUnavailable}
      />
      {offenses !== null && <OffensesSection offenses={offenses} />}
    </>
  );
}

/**
 * The channel's enum label map, rendered "0=PAD_HOLD, 1=IGNITION, …" —
 * null when the channel declares none. The metadata is a JSON object
 * (the catalog always carries one, "{}" when undeclared); a malformed
 * payload reads as none rather than crashing the inspector. Integer-like
 * keys come back in numeric order (the JS object-key rule), so the codes
 * render sorted without a sort.
 */
function enumLabels(metadata: string | null | undefined): string | null {
  if (!metadata) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(metadata);
  } catch {
    return null;
  }
  const map =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as { enum_map?: unknown }).enum_map
      : undefined;
  if (typeof map !== 'object' || map === null) return null;
  const entries = Object.entries(map as Record<string, unknown>);
  return entries.length > 0
    ? entries.map(([code, label]) => `${code}=${label}`).join(', ')
    : null;
}

function ChannelInspector({
  channel,
  plotted,
  onAdd,
  onRemove,
  tags,
  selectedTagId,
  onJumpToTag,
  onEditTag,
  onDeleteTag,
  tagsReadOnly,
  tagsUnavailable,
  offenses,
}: {
  channel: PlotChannel;
  plotted: boolean;
  onAdd: () => void;
  onRemove: () => void;
  tags: Tag[];
  selectedTagId: string | null;
  onJumpToTag: (tag: Tag) => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
  tagsReadOnly: boolean;
  tagsUnavailable: boolean;
  offenses: OffensesView | null;
}) {
  const enumMap = enumLabels(channel.metadata);
  return (
    <>
      <h2 className="text-base font-semibold tracking-tight">
        {channel.name}
        {channel.unit && (
          <>
            {' '}
            <span className="text-muted-foreground">({channel.unit})</span>
          </>
        )}
      </h2>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Source column</dt>
        <dd className="truncate">{channel.sourceColumn}</dd>
        <dt className="text-muted-foreground">Type</dt>
        <dd>{channel.valueType ?? '—'}</dd>
        {enumMap !== null && (
          <>
            <dt className="text-muted-foreground">Enum map</dt>
            <dd>{enumMap}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Rows</dt>
        <dd>{channel.rowCount ?? '—'}</dd>
        <dt className="text-muted-foreground">Time range</dt>
        <dd>{formatUtcRange(channel.tsMin, channel.tsMax)}</dd>
        <dt className="text-muted-foreground">Run</dt>
        <dd>
          <Link
            to={`/run/${channel.runId}`}
            className="text-link hover:underline"
          >
            {channel.runName}
          </Link>
        </dd>
      </dl>
      <div className="mt-4">
        {plotted ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs text-link">
              <CheckIcon aria-hidden="true" className="size-3.5" />
              Plotted
            </span>
            <Button variant="outline" size="sm" onClick={onRemove}>
              <XIcon aria-hidden="true" data-icon="inline-start" />
              Remove from plot
            </Button>
          </div>
        ) : (
          <Button size="sm" onClick={onAdd}>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            Add to plot
          </Button>
        )}
      </div>
      <TagsSection
        tags={tags}
        selectedTagId={selectedTagId}
        onJumpToTag={onJumpToTag}
        onEditTag={onEditTag}
        onDeleteTag={onDeleteTag}
        readOnly={tagsReadOnly}
        unavailable={tagsUnavailable}
      />
      {offenses !== null && <OffensesSection offenses={offenses} />}
    </>
  );
}

/**
 * The run's tag list (annotations design D4 / REQ-ann.view): name, anchor
 * stamp, span duration when set, and the metadata pairs; selecting an
 * entry brings its anchor into view (the caller jumps the shared lens).
 * The list is the authoritative surface for dense anchors — clustered
 * markers on the plot collapse to a count badge, and every tag here
 * remains reachable. Edit/Delete follow the management rules (D6): the
 * frozen set in a replay session renders read-only.
 */
function TagsSection({
  tags,
  selectedTagId,
  onJumpToTag,
  onEditTag,
  onDeleteTag,
  readOnly,
  unavailable,
}: {
  tags: Tag[];
  selectedTagId: string | null;
  onJumpToTag: (tag: Tag) => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
  readOnly: boolean;
  /** The run has no tag feed in this session (a replay never captured
   *  it — D3): the empty state says so instead of "No tags yet."
   *  (CR-ann-7). */
  unavailable: boolean;
}) {
  const listRef = useRef<HTMLOListElement>(null);

  // A marker click selects on the plot: the list scrolls to the entry
  // (design D4 — "the list scrolls to it"). The deps ride the tags too:
  // a refetch that reorders the list re-finds the entry.
  useEffect(() => {
    if (selectedTagId === null) return;
    const entry = listRef.current?.querySelector<HTMLElement>(
      `[data-tag-entry="${selectedTagId}"]`,
    );
    entry?.scrollIntoView({ block: 'nearest' });
  }, [selectedTagId, tags]);

  return (
    <div className="mt-4">
      <h3 className="text-xs font-medium text-muted-foreground">
        Tags{tags.length > 0 ? ` (${tags.length})` : ''}
      </h3>
      {tags.length === 0 ? (
        unavailable ? (
          <p className="mt-1 text-xs text-muted-foreground">
            This run is not part of the snapshot — a replay shows the captured
            runs' tags only.
          </p>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">No tags yet.</p>
        )
      ) : (
        <ol
          ref={listRef}
          data-testid="tag-list"
          className="mt-1 space-y-1.5 text-xs"
        >
          {tags.map((tag) => {
            const selected = tag.id === selectedTagId;
            return (
              <li
                key={tag.id}
                data-tag-entry={tag.id}
                className={cn(
                  'rounded border px-2 py-1.5',
                  selected && 'border-primary/60 bg-primary/10',
                )}
              >
                <div className="flex items-start justify-between gap-1">
                  <button
                    type="button"
                    data-tag-select={tag.id}
                    className="min-w-0 flex-1 text-left font-medium hover:text-link"
                    aria-pressed={selected}
                    onClick={() => onJumpToTag(tag)}
                  >
                    <span className="block truncate">{tag.name}</span>
                    <span className="block font-mono tabular-nums text-muted-foreground">
                      {tag.end === null
                        ? formatTagStamp(tag.start)
                        : `${formatTagStamp(tag.start)} – ${formatTagStamp(
                            tag.end,
                          )} (${formatSpanDuration(tag.start, tag.end)})`}
                    </span>
                  </button>
                  {!readOnly && (
                    <span className="flex shrink-0 -mr-1">
                      <button
                        type="button"
                        aria-label={`Edit tag ${tag.name}`}
                        title="Edit tag"
                        className="grid size-5 place-items-center text-muted-foreground hover:text-foreground"
                        onClick={() => onEditTag(tag)}
                      >
                        <PencilSimpleIcon
                          aria-hidden="true"
                          className="size-3"
                        />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete tag ${tag.name}`}
                        title="Delete tag"
                        className="grid size-5 place-items-center text-muted-foreground hover:text-destructive"
                        onClick={() => onDeleteTag(tag)}
                      >
                        <TrashIcon aria-hidden="true" className="size-3" />
                      </button>
                    </span>
                  )}
                </div>
                {tag.metadata.length > 0 && (
                  <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                    {tag.metadata.map((kv, i) => (
                      <Fragment key={i}>
                        <dt className="text-muted-foreground">{kv.key}</dt>
                        <dd className="truncate">{kv.value}</dd>
                      </Fragment>
                    ))}
                  </dl>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/**
 * The run's review offenses (amendment A3): the merged spans listed in the
 * Tags-section idiom, each with a clear (×). Clearing is a VIEW decision —
 * session state that hides the span's band; the recorded check keeps its
 * offense (a review is history). A section-level toggle shows or hides
 * every offense band for the run, and the footer restores a session of
 * clearing. The bands themselves render through the annotation band path
 * (TagOverlay); this list is their authoritative surface, so the bands are
 * decorative and the controls live here.
 */
function OffensesSection({ offenses }: { offenses: OffensesView }) {
  const {
    spans,
    clearedKeys,
    bandsHidden,
    onToggleBands,
    onClearSpan,
    onRestoreSpan,
    onRestoreAll,
  } = offenses;
  const clearedCount = spans.reduce(
    (n, span) => (clearedKeys.has(offenseSpanKey(span)) ? n + 1 : n),
    0,
  );
  const reviewNames = [...new Set(spans.map((span) => span.reviewName))];
  const multiReview = reviewNames.length > 1;
  return (
    <div className="mt-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          Offenses ({spans.length})
        </h3>
        {reviewNames.length === 1 && (
          <span className="truncate text-[0.66rem] text-muted-foreground">
            review: {reviewNames[0]}
          </span>
        )}
        {multiReview && (
          <span className="shrink-0 text-[0.66rem] text-muted-foreground">
            {reviewNames.length} reviews
          </span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={!bandsHidden}
        onClick={onToggleBands}
        className="mt-2 flex w-full items-center gap-2 rounded border px-2 py-1.5 text-xs hover:bg-accent"
      >
        <span
          aria-hidden="true"
          className={cn(
            'relative h-3.5 w-6 shrink-0 rounded-full transition-colors',
            bandsHidden ? 'bg-muted' : 'bg-primary',
          )}
        >
          <span
            className={cn(
              'absolute top-0.5 size-2.5 rounded-full bg-background transition-all',
              bandsHidden ? 'left-0.5' : 'left-3',
            )}
          />
        </span>
        Show offense bands
      </button>
      <ol data-testid="offense-list" className="mt-1.5 space-y-1 text-xs">
        {spans.map((span) => {
          const key = offenseSpanKey(span);
          const cleared = clearedKeys.has(key);
          const label = offenseSpanLabel(span);
          return (
            <li
              key={key}
              data-offense-entry={key}
              className={cn(
                'flex items-center gap-2 rounded border px-2 py-1.5',
                cleared && 'opacity-45',
              )}
            >
              <span className="shrink-0 font-mono tabular-nums">{label}</span>
              <span className="shrink-0 font-mono text-link">
                {span.channel}
              </span>
              <span
                className="min-w-0 flex-1 truncate text-muted-foreground"
                title={
                  multiReview
                    ? `${span.checkName} · ${span.reviewName}`
                    : span.checkName
                }
              >
                {multiReview
                  ? `${span.checkName} · ${span.reviewName}`
                  : span.checkName}
              </span>
              {cleared ? (
                <button
                  type="button"
                  className="shrink-0 text-[0.66rem] text-link hover:underline"
                  onClick={() => onRestoreSpan(span)}
                >
                  restore
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`Clear offense on ${span.channel} at ${label}`}
                  title="Clear — hides the band; the check keeps its offense"
                  className="grid size-5 shrink-0 place-items-center text-muted-foreground hover:text-destructive"
                  onClick={() => onClearSpan(span)}
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {clearedCount > 0 && (
        <p className="mt-1.5 text-[0.66rem] text-muted-foreground">
          <button
            type="button"
            className="text-link hover:underline"
            onClick={onRestoreAll}
          >
            Restore all cleared ({clearedCount})
          </button>
          {' · '}clearing hides the band; the check keeps its offense
        </p>
      )}
    </div>
  );
}
