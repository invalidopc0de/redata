import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from 'urql';
import { Link } from 'react-router';
import {
  ArrowRightIcon,
  CloudArrowUpIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import type { IngestJobStatus } from '@/api/generated/graphql';
import { ingestJobsQuery } from '@/api/operations';
import { formatBytes } from '@/api/timeseries';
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
  /** Bumped after a successful upload → refetch jobs. */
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
 * The RunInfo Telemetry section (US-ts.jobs): ingest jobs with live status
 * and the jump to plotting. The flat "Ingested channels" table is gone
 * (stream-hierarchy D10 half 2, Mark's PDR follow-up): Explore is the
 * channel browser now — a flat channel list is unusable at the vehicle
 * scale, and the tree there shows the same channels qualified.
 *
 * Polling: while any job is RECEIVED/INGESTING the jobs list refetches every
 * 2s; when the last unsettled job settles, polling ends — no idle traffic.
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

  const jobs = useMemo(
    () => jobsState.data?.ingestJobs ?? [],
    [jobsState.data],
  );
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

  // A successful upload: pull the new job without waiting for the next poll
  // tick.
  const firstSignal = useRef(true);
  useEffect(() => {
    if (firstSignal.current) {
      firstSignal.current = false;
      return;
    }
    void refetchJobs();
  }, [refreshSignal, refetchJobs]);

  const loading = jobsState.fetching && !jobsState.data;
  const error = jobsState.error;
  const empty = !loading && !error && jobs.length === 0;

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

      {/* The jump to plotting stays (the flat "Ingested channels" table it
          used to sit under is gone — Explore is the channel browser, D10
          half 2). */}
      {!loading && !error && jobs.length > 0 && (
        <Button variant="outline" size="sm" asChild className="mt-3">
          <Link to={`/explore?run=${runId}`}>
            Explore channels
            <ArrowRightIcon aria-hidden="true" data-icon="inline-end" />
          </Link>
        </Button>
      )}
    </section>
  );
}
