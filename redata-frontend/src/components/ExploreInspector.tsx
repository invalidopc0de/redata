import { Fragment } from 'react';
import { useQuery } from 'urql';
import { Link } from 'react-router';
import {
  ArrowRightIcon,
  CaretRightIcon,
  CheckIcon,
  PlusIcon,
  SidebarIcon,
  WarningOctagonIcon,
  XIcon,
} from '@phosphor-icons/react';
import { ingestJobsQuery, runChannelsQuery, runQuery } from '@/api/operations';
import { formatUtcRange, type PlotChannel } from '@/api/timeseries';
import type { TreeSelection } from '@/components/ChannelTree';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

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
          <RunInspector runId={selection.id} />
        ) : (
          <ChannelInspector
            channel={selection.channel}
            plotted={plottedIds.has(selection.channel.id)}
            onAdd={() => onAddToPlot(selection.channel)}
            onRemove={() => onRemoveFromPlot(selection.channel.id)}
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

function RunInspector({ runId }: { runId: string }) {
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
    </>
  );
}

function ChannelInspector({
  channel,
  plotted,
  onAdd,
  onRemove,
}: {
  channel: PlotChannel;
  plotted: boolean;
  onAdd: () => void;
  onRemove: () => void;
}) {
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
    </>
  );
}
