import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from 'urql';
import {
  CaretDownIcon,
  CaretRightIcon,
  CloudArrowUpIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import type { IngestJobStatus } from '@/api/generated/graphql';
import { ingestJobsQuery } from '@/api/operations';
import { formatBytes } from '@/api/timeseries';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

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

/**
 * One job row in a status column: filename, size, and the status detail.
 * A divider-separated row inside the column card — the bordered-card look
 * (option A on the 2026-12-08 design pick page), confirmed by Mark the
 * same day.
 */
function JobItem({ job }: { job: { id: string; filename: string; sizeBytes: number; status: IngestJobStatus; timeColumn: string | null } }) {
  return (
    <li className="border-b border-border px-2 py-1.5 text-xs last:border-b-0">
      <div className="truncate font-medium" title={job.filename}>
        {job.filename}
      </div>
      <div className="mt-0.5 flex items-center justify-between gap-2 text-muted-foreground">
        <span>{formatBytes(job.sizeBytes)}</span>
        {job.status === 'INGESTING' && (
          <span className="inline-flex items-center gap-1">
            ingesting
            <Spinner className="size-3" aria-hidden="true" />
          </span>
        )}
        {job.status === 'COMPLETE' && job.timeColumn && (
          <span className="truncate" title={`time column: ${job.timeColumn}`}>
            time <code>{job.timeColumn}</code>
          </span>
        )}
      </div>
    </li>
  );
}

/**
 * One status column: a toggleable header (caret + title + count) over a
 * scrollable list. COLLAPSIBLE PER COLUMN (Mark's demo pass, refining his
 * first ask): the section itself stays visible — its columns' counts are the
 * at-a-glance state — and each list folds independently. The open state and
 * the auto-expand rule live in the PARENT (TelemetrySection): a column the
 * user folded must be re-openable by the parent when live ingestion starts.
 */
function JobColumn({
  columnKey,
  title,
  jobs,
  open,
  onToggle,
}: {
  columnKey: string;
  title: string;
  jobs: { id: string; filename: string; sizeBytes: number; status: IngestJobStatus; timeColumn: string | null }[];
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="min-w-0 border border-border bg-card">
      <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        <button
          type="button"
          id={`jobs-${columnKey}-toggle`}
          aria-expanded={open}
          aria-controls={`jobs-${columnKey}-list`}
          onClick={onToggle}
          className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left hover:bg-accent hover:text-foreground"
        >
          {open ? (
            <CaretDownIcon aria-hidden="true" className="size-3" />
          ) : (
            <CaretRightIcon aria-hidden="true" className="size-3" />
          )}
          {title} <span className="font-normal">({jobs.length})</span>
        </button>
      </h4>
      {/* Always mounted so the toggle's aria-controls never dangles when
          folded (CR-4-5 — the RunSelectorDialog columns use this same
          pattern); `hidden` is the collapsed state, and it keeps the list
          out of the accessibility tree while folded. */}
      <ul
        id={`jobs-${columnKey}-list`}
        aria-labelledby={`jobs-${columnKey}-toggle`}
        hidden={!open}
        className="max-h-56 overflow-y-auto border-t border-border"
      >
        {jobs.map((job) => (
          <JobItem key={job.id} job={job} />
        ))}
        {jobs.length === 0 && (
          <li className="px-2 py-1.5 text-xs text-muted-foreground">None</li>
        )}
      </ul>
    </div>
  );
}

/**
 * The RunInfo Telemetry section (US-ts.jobs): ingest jobs with live status
 * and the jump to plotting. The flat "Ingested channels" table is gone
 * (stream-hierarchy D10 half 2, Mark's PDR follow-up): Explore is the
 * channel browser now — a flat channel list is unusable at the vehicle
 * scale, and the tree there shows the same channels qualified.
 *
 * Layout (Mark's demo pass, 2026-12-08): three scrollable status columns —
 * queued / in progress / ingested — each COLLAPSIBLE PER COLUMN (his
 * refinement of the first ask: not one section-level disclosure). The
 * section itself stays visible; a folded column keeps its count in the
 * header. FAILED jobs are not "ingested": they surface in a compact
 * destructive strip above the columns instead of a fourth column. The
 * In progress column re-opens when live ingestion starts (a 0→non-zero
 * transition, so a manual fold mid-burst is respected until the next
 * burst). The Explore jump moved to the run page header (RunInfo).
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

  // Per-column collapse (Mark's demo pass, refined: "instead of making the
  // entire ingest jobs section collapsible — each column was collapsible").
  // All three open by default; the In progress column re-opens on the
  // 0→non-zero TRANSITION of live ingestion, so a manual fold mid-burst is
  // respected until the next burst starts (the same rule the section-level
  // disclosure had, now at column granularity).
  const [colOpen, setColOpen] = useState({
    queued: true,
    inProgress: true,
    ingested: true,
  });
  const toggleColumn = (key: keyof typeof colOpen) =>
    setColOpen((prev) => ({ ...prev, [key]: !prev[key] }));

  const loading = jobsState.fetching && !jobsState.data;
  const error = jobsState.error;
  const empty = !loading && !error && jobs.length === 0;

  const queued = jobs.filter((job) => job.status === 'RECEIVED');
  const inProgress = jobs.filter((job) => job.status === 'INGESTING');
  const ingested = jobs.filter((job) => job.status === 'COMPLETE');
  const failed = jobs.filter((job) => job.status === 'FAILED');

  const prevBusy = useRef(false);
  useEffect(() => {
    const busy = inProgress.length > 0;
    if (busy && !prevBusy.current) {
      // Bail out when the column is already open (same reference → no
      // re-render): mounting with live jobs must not churn state.
      setColOpen((prev) =>
        prev.inProgress ? prev : { ...prev, inProgress: true },
      );
    }
    prevBusy.current = busy;
  }, [inProgress.length]);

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

          {failed.length > 0 && (
            <Alert variant="destructive" className="mb-2 py-2">
              <WarningOctagonIcon aria-hidden="true" />
              <AlertDescription className="text-xs">
                <ul className="space-y-0.5">
                  {failed.map((job) => (
                    <li
                      key={job.id}
                      className="truncate"
                      title={job.error ?? undefined}
                    >
                      {job.filename}: {job.error ?? 'failed'} — re-upload the
                      file to retry.
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}

          {/* items-start: each column hugs ITS content. The grid default
              (stretch) would keep a collapsed column's bordered shell at
              the row's full height — "contents hidden, background not"
              (Mark, 2026-12-08) — and pad short open columns with empty
              card. Collapsed = header-only card; open = header + list. */}
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-3">
            <JobColumn
              columnKey="queued"
              title="Queued"
              jobs={queued}
              open={colOpen.queued}
              onToggle={() => toggleColumn('queued')}
            />
            <JobColumn
              columnKey="inProgress"
              title="In progress"
              jobs={inProgress}
              open={colOpen.inProgress}
              onToggle={() => toggleColumn('inProgress')}
            />
            <JobColumn
              columnKey="ingested"
              title="Ingested"
              jobs={ingested}
              open={colOpen.ingested}
              onToggle={() => toggleColumn('ingested')}
            />
          </div>
        </>
      )}
    </section>
  );
}
