import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from 'urql';
import { Link } from 'react-router';
import {
  ArrowRightIcon,
  CloudArrowUpIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import type { IngestJobStatus } from '@/api/generated/graphql';
import { ingestJobsQuery, runChannelsQuery } from '@/api/operations';
import { formatBytes, formatUtcRange } from '@/api/timeseries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface TelemetrySectionProps {
  runId: string;
  /** Opens the upload dialog (US-ts.upload). */
  onUpload: () => void;
  /** Bumped after a successful upload → refetch jobs + channels. */
  refreshSignal: number;
}

const POLL_INTERVAL_MS = 2000;

function isInflight(status: IngestJobStatus): boolean {
  return status === 'RECEIVED' || status === 'INGESTING';
}

function StatusBadge({ status }: { status: IngestJobStatus }) {
  switch (status) {
    case 'COMPLETE':
      return <Badge>COMPLETE</Badge>;
    case 'FAILED':
      return <Badge variant="destructive">FAILED</Badge>;
    case 'INGESTING':
      return (
        <Badge variant="outline">
          INGESTING
          <Spinner className="ml-1 size-3" aria-hidden="true" />
        </Badge>
      );
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

/**
 * The RunInfo Telemetry section (US-ts.jobs / US-ts.channels): ingest jobs
 * with live status, the ingested-channel table, and the jump to plotting.
 *
 * Polling: while any job is RECEIVED/INGESTING the jobs list refetches every
 * 2s; when the last unsettled job settles, the channels table refreshes once
 * (piggybacking the poll stop) and polling ends — no idle traffic.
 */
export function TelemetrySection({
  runId,
  onUpload,
  refreshSignal,
}: TelemetrySectionProps) {
  const [jobsState, refetchJobs] = useQuery({
    query: ingestJobsQuery,
    variables: { runId },
  });
  const [channelsState, refetchChannels] = useQuery({
    query: runChannelsQuery,
    variables: { runId },
  });

  const jobs = useMemo(
    () => jobsState.data?.ingestJobs ?? [],
    [jobsState.data],
  );
  const channels = channelsState.data?.runChannels ?? [];
  // R-12 (review round 1): a transient poll error must not end polling —
  // the jobs keep settling server-side. Fall back to the last successful
  // read while the current one errors; stop only when a good read says
  // everything settled.
  const lastGoodJobs = useRef(jobs);
  useEffect(() => {
    if (!jobsState.error && jobsState.data) lastGoodJobs.current = jobs;
  }, [jobsState.error, jobsState.data, jobs]);
  const inflight = (jobsState.error ? lastGoodJobs.current : jobs).some((job) =>
    isInflight(job.status),
  );

  useEffect(() => {
    if (!inflight) return;
    const id = window.setInterval(() => {
      void refetchJobs();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [inflight, refetchJobs]);

  // Piggyback the poll stop: when the last unsettled job settles, refresh
  // the channels table once (the run's queryable data just changed).
  const wasInflight = useRef(false);
  useEffect(() => {
    if (wasInflight.current && !inflight) void refetchChannels();
    wasInflight.current = inflight;
  }, [inflight, refetchChannels]);

  // A successful upload: pull the new job (and, once it settles, channels)
  // without waiting for the next poll tick.
  const firstSignal = useRef(true);
  useEffect(() => {
    if (firstSignal.current) {
      firstSignal.current = false;
      return;
    }
    void refetchJobs();
    void refetchChannels();
  }, [refreshSignal, refetchJobs, refetchChannels]);

  const loading = jobsState.fetching && !jobsState.data;
  const error = jobsState.error ?? channelsState.error;
  const empty =
    !loading && !error && jobs.length === 0 && channels.length === 0;

  return (
    <section aria-labelledby="telemetry-heading" className="mt-6">
      <h2
        id="telemetry-heading"
        className="mb-2 text-lg font-semibold tracking-tight"
      >
        Telemetry
      </h2>

      {loading && (
        <div className="flex justify-center py-3">
          <Spinner className="size-4" />
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <WarningOctagonIcon aria-hidden="true" />
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      )}

      {empty && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">No telemetry yet.</p>
          <Button variant="outline" size="sm" onClick={onUpload}>
            <CloudArrowUpIcon aria-hidden="true" data-icon="inline-start" />
            Upload telemetry
          </Button>
        </div>
      )}

      {!loading && !error && jobs.length > 0 && (
        <>
          <h3 className="mt-3 mb-1.5 text-sm font-semibold">Ingest jobs</h3>
          <Table
            containerProps={{
              role: 'region',
              'aria-label': 'Ingest jobs',
              tabIndex: 0,
            }}
          >
            <TableHeader>
              <TableRow>
                <TableHead scope="col">File</TableHead>
                <TableHead scope="col">Size</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Channels</TableHead>
                <TableHead scope="col">Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.map((job) => (
                <TableRow key={job.id}>
                  <TableCell className="max-w-52 truncate">
                    {job.filename}
                  </TableCell>
                  <TableCell>{formatBytes(job.sizeBytes)}</TableCell>
                  <TableCell>
                    <StatusBadge status={job.status} />
                  </TableCell>
                  <TableCell>{job.channelCount ?? '—'}</TableCell>
                  <TableCell>
                    {job.status === 'COMPLETE' && job.timeColumn && (
                      <span className="text-xs">
                        time <code>{job.timeColumn}</code>
                      </span>
                    )}
                    {job.status === 'FAILED' && job.error && (
                      <span className="block">
                        {/* Full text stays in the DOM (screen readers get
                            it); `truncate` is the visual clip and `title`
                            the hover reveal — the story's rule. */}
                        <span
                          className="block max-w-64 truncate text-xs"
                          title={job.error}
                        >
                          {job.error}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          Re-upload the file to retry.
                        </span>
                      </span>
                    )}
                    {job.status !== 'COMPLETE' && job.status !== 'FAILED' && (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}

      {!loading && !error && channels.length > 0 && (
        <>
          <h3 className="mt-4 mb-1.5 text-sm font-semibold">
            Ingested channels
          </h3>
          <Table
            containerProps={{
              role: 'region',
              'aria-label': 'Ingested channels',
              tabIndex: 0,
            }}
          >
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Channel</TableHead>
                <TableHead scope="col">Unit</TableHead>
                <TableHead scope="col">Rows</TableHead>
                <TableHead scope="col">Time range</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {channels.map((channel) => (
                <TableRow key={channel.id}>
                  <TableCell>{channel.name}</TableCell>
                  <TableCell>{channel.unit ?? '—'}</TableCell>
                  <TableCell>{channel.rowCount ?? '—'}</TableCell>
                  <TableCell>
                    {formatUtcRange(channel.tsMin, channel.tsMax)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Button variant="outline" size="sm" asChild className="mt-2">
            <Link to={`/explore?run=${runId}`}>
              Explore these channels
              <ArrowRightIcon aria-hidden="true" data-icon="inline-end" />
            </Link>
          </Button>
        </>
      )}
    </section>
  );
}
