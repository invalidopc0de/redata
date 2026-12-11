import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { useQuery } from 'urql';
import { useSearchParams } from 'react-router';
import {
  CaretDownIcon,
  CaretRightIcon,
  CheckCircleIcon,
  MinusCircleIcon,
  WarningIcon,
  WarningOctagonIcon,
  XCircleIcon,
} from '@phosphor-icons/react';
import type {
  CheckStatus,
  ReviewQuery,
  ReviewVerdict,
  RunningReviewsQuery,
  VerificationStatus,
} from '@/api/generated/graphql';
import { reviewQuery, runningReviewsQuery } from '@/api/operations';
import { formatTagStamp } from '@/api/tags';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

// The three-column review board (reviews design D5): column 1 lists the
// running reviews grouped by run, column 2 the selected review's derived
// verifications (D2/D3), column 3 the selected verification's checks,
// each expandable to its message and details. Live updates by polling
// (D4): 3s while any review runs, stopped when none is — the board is the
// live surface; the Run info section fetches on mount.

// The design's interval (D4). The telemetry columns poll at 2s for jobs
// that settle in seconds; reviews settle in minutes.
const POLL_INTERVAL_MS = 3000;

// The generated query shapes carry the selected fields; alias them so the
// row components stay readable.
type RunningReviewRow = RunningReviewsQuery['runningReviews'][number];
type DetailReview = NonNullable<ReviewQuery['review']>;
type Verification = DetailReview['verifications'][number];

// One icon + colour per status value (D3's aggregate space and the check
// statuses share it — checks never carry WARNING, and a verification's
// status is always derived). The icons are aria-hidden: each row carries
// the status as sr-only text beside them.
const STATUS_STYLE: Record<
  CheckStatus | VerificationStatus,
  {
    Icon: ComponentType<{
      className?: string;
      'aria-hidden'?: boolean | 'true' | 'false';
    }>;
    className: string;
    label: string;
  }
> = {
  PASS: { Icon: CheckCircleIcon, className: 'text-green-600', label: 'pass' },
  FAIL: { Icon: XCircleIcon, className: 'text-destructive', label: 'fail' },
  ERROR: {
    Icon: WarningOctagonIcon,
    className: 'text-orange-500',
    label: 'error',
  },
  WARNING: { Icon: WarningIcon, className: 'text-amber-500', label: 'warning' },
  SKIP: {
    Icon: MinusCircleIcon,
    className: 'text-muted-foreground',
    label: 'skip',
  },
};

function StatusIcon({
  status,
  className,
}: {
  status: CheckStatus | VerificationStatus;
  className?: string;
}) {
  const { Icon, className: tone, label } = STATUS_STYLE[status];
  return (
    <>
      <Icon className={cn('size-3.5 shrink-0', tone, className)} aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </>
  );
}

function VerdictBadge({ verdict }: { verdict: ReviewVerdict }) {
  const label = verdict.toLowerCase();
  if (verdict === 'FAIL') {
    return (
      <Badge variant="destructive" className="capitalize">
        {label}
      </Badge>
    );
  }
  if (verdict === 'PASS') {
    return (
      <Badge variant="outline" className="capitalize text-green-600">
        {label}
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="capitalize">
      {label}
    </Badge>
  );
}

/** Pretty-print a JSON payload string; fall back to the raw text if it
 * ever fails to parse (the server validates on write, so this is belt). */
function formatJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

interface RunGroup {
  runId: string;
  runName: string;
  reviews: RunningReviewRow[];
}

/**
 * Column 1's grouping (D5): running reviews grouped by run, in first-
 * appearance order. A deep-linked FINISHED review joins its run's group
 * marked complete (the `extra` argument), so the detail columns are never
 * orphaned — when its run already has a group it joins that one, otherwise
 * the group appears for it alone.
 */
function groupByRun(
  reviews: RunningReviewRow[],
  extra: DetailReview | null,
): RunGroup[] {
  const groups: RunGroup[] = [];
  const byRun = new Map<string, RunGroup>();
  const add = (review: RunningReviewRow, runName: string) => {
    let group = byRun.get(review.runId);
    if (!group) {
      group = { runId: review.runId, runName, reviews: [] };
      byRun.set(review.runId, group);
      groups.push(group);
    }
    group.reviews.push(review);
  };
  for (const review of reviews) {
    add(review, review.run.name);
  }
  if (
    extra &&
    extra.status !== 'RUNNING' &&
    !reviews.some((review) => review.id === extra.id)
  ) {
    add(extra, extra.run.name);
  }
  return groups;
}

function ReviewRow({
  review,
  selected,
  onSelect,
}: {
  review: RunningReviewRow;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li className="border-b border-border last:border-b-0">
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        className={cn(
          'flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent',
          selected && 'bg-muted font-medium',
        )}
      >
        <span className="truncate font-medium">{review.name}</span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          {review.status === 'COMPLETE' && review.verdict ? (
            <VerdictBadge verdict={review.verdict} />
          ) : (
            <span className="inline-flex items-center gap-1">
              running
              <Spinner className="size-3" aria-hidden="true" />
            </span>
          )}
          <span className="truncate" title={formatTagStamp(review.startedAt)}>
            {formatTagStamp(review.startedAt)}
          </span>
        </span>
      </button>
    </li>
  );
}

function VerificationRow({
  verification,
  selected,
  onSelect,
}: {
  verification: Verification;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <li className="border-b border-border last:border-b-0">
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        className={cn(
          'flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent',
          selected && 'bg-muted font-medium',
        )}
      >
        <StatusIcon status={verification.status} />
        <span className="truncate font-medium">{verification.name}</span>
        <span className="ml-auto shrink-0 text-muted-foreground">
          {verification.checks.length}
        </span>
      </button>
    </li>
  );
}

/**
 * Column 3: the selected verification's checks, each expandable to its
 * message and details (D5 — the mockup's "<Log messages>"). The expansion
 * is a button controlling a region (D11); the component is keyed by review
 * and verification in the parent, so switching selections remounts it and
 * the expansion state starts fresh.
 */
function ChecksColumn({ verification }: { verification: Verification }) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (index: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  return (
    <ul className="max-h-[70vh] overflow-y-auto">
      {verification.checks.map((check, index) => {
        const open = expanded.has(index);
        return (
          <li key={`${check.check}-${check.recordedAt}-${index}`} className="border-b border-border last:border-b-0">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`check-region-${index}`}
              onClick={() => toggle(index)}
              className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent"
            >
              {open ? (
                <CaretDownIcon className="size-3 shrink-0" aria-hidden="true" />
              ) : (
                <CaretRightIcon className="size-3 shrink-0" aria-hidden="true" />
              )}
              <StatusIcon status={check.status} />
              <span className="truncate font-medium">{check.check}</span>
              {check.severity === 'WARNING' && (
                <Badge variant="outline" className="shrink-0 text-amber-600">
                  warning
                </Badge>
              )}
              <span
                className="ml-auto shrink-0 text-muted-foreground"
                title={formatTagStamp(check.recordedAt)}
              >
                {formatTagStamp(check.recordedAt)}
              </span>
            </button>
            {/* Always mounted so the toggle's aria-controls never dangles
                when folded (the RunSelectorDialog columns' pattern);
                `hidden` is the collapsed state and keeps the region out of
                the accessibility tree while folded. */}
            <div
              id={`check-region-${index}`}
              hidden={!open}
              className="border-t border-border px-2 py-1.5 text-xs"
            >
              <p className="text-muted-foreground">{check.message}</p>
              {check.details !== null && (
                <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-[0.625rem]">
                  {formatJson(check.details)}
                </pre>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Column({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 border border-border bg-card">
      <h2 className="border-b border-border px-2 py-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h2>
      {children}
    </div>
  );
}

function ColumnNotice({ children }: { children: ReactNode }) {
  return (
    <p className="px-2 py-3 text-xs text-muted-foreground">{children}</p>
  );
}

/**
 * The /reviews board (reviews design D4/D5). The URL carries the selected
 * review (?review=<id>) so a selection is deep-linkable and shareable; the
 * verification selection is local (it belongs to the review, not the
 * address). Polling runs while any review is running and refetches both
 * queries, so a check recorded elsewhere lands in column 3 without a
 * manual refresh; a transient poll error keeps the last good read (the
 * telemetry columns' rule) and never ends polling.
 */
export function ReviewBoard() {
  const [searchParams, setSearchParams] = useSearchParams();
  // An empty ?review= is no selection (the detail query must never run
  // with id '').
  const selectedReviewId = searchParams.get('review') || null;

  const [runningState, refetchRunning] = useQuery({
    query: runningReviewsQuery,
  });
  const runningReviews = useMemo(
    () => (runningState.data?.runningReviews ?? []) as RunningReviewRow[],
    [runningState.data],
  );
  const lastGoodRunning = useRef(runningReviews);
  useEffect(() => {
    if (!runningState.error && runningState.data) {
      lastGoodRunning.current = runningReviews;
    }
  }, [runningState.error, runningState.data, runningReviews]);
  const reviews = runningState.error
    ? lastGoodRunning.current
    : runningReviews;

  // The board's landing state (US-review.board's AC): column 1 selects
  // the FIRST running review — the oldest, the column's first row — when
  // the address carries no selection. The selection lands in the URL
  // (replace, not push: the auto-selection is where the board lands, not
  // a navigation the back button should unwind), so every downstream
  // reader — the detail query, the aria-current pins — sees one source of
  // truth, and the landing address is shareable like any selection's.
  useEffect(() => {
    if (selectedReviewId !== null) return;
    // Wait for the list to settle: a loading board has nothing to select.
    if (runningState.fetching && !runningState.data) return;
    const first = reviews[0];
    if (!first) return;
    const next = new URLSearchParams(searchParams);
    next.set('review', first.id);
    setSearchParams(next, { replace: true });
  }, [
    selectedReviewId,
    reviews,
    runningState.fetching,
    runningState.data,
    searchParams,
    setSearchParams,
  ]);

  const [detailState, refetchDetail] = useQuery({
    query: reviewQuery,
    variables: { id: selectedReviewId ?? '' },
    pause: selectedReviewId === null,
  });
  const detail = (detailState.data?.review ?? null) as DetailReview | null;

  const [selectedVerification, setSelectedVerification] = useState<
    string | null
  >(null);
  const verifications = useMemo(
    () => detail?.verifications ?? [],
    [detail],
  );
  // Auto-select the first verification when the selection is absent or
  // stale (a review switch, or a refetch that dropped it); the guard keeps
  // a live selection stable across polls.
  useEffect(() => {
    if (verifications.length === 0) {
      if (selectedVerification !== null) setSelectedVerification(null);
      return;
    }
    if (
      selectedVerification === null ||
      !verifications.some((v) => v.name === selectedVerification)
    ) {
      setSelectedVerification(verifications[0].name);
    }
  }, [verifications, selectedVerification]);

  const anyRunning = reviews.some((review) => review.status === 'RUNNING');
  useEffect(() => {
    if (!anyRunning) return;
    const id = window.setInterval(() => {
      void refetchRunning();
      // The paused detail query (no selection) must not be refetched:
      // urql's refetch bypasses pause, so an unguarded tick would fire a
      // doomed review(id: "") request every interval per open board.
      if (selectedReviewId !== null) void refetchDetail();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [anyRunning, selectedReviewId, refetchRunning, refetchDetail]);

  const selectReview = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('review', id);
    setSearchParams(next);
  };

  const groups = groupByRun(reviews, detail);
  const runningLoading = runningState.fetching && !runningState.data;
  const detailLoading =
    selectedReviewId !== null && detailState.fetching && !detailState.data;
  const selectedVerificationRow =
    verifications.find((v) => v.name === selectedVerification) ?? null;

  return (
    <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Column title="Running reviews">
        {runningLoading && (
          <div className="flex justify-center py-3">
            <Spinner className="size-4" />
          </div>
        )}
        {runningState.error && (
          <Alert variant="destructive" className="m-2">
            <WarningOctagonIcon aria-hidden="true" />
            <AlertDescription>{runningState.error.message}</AlertDescription>
          </Alert>
        )}
        {!runningLoading &&
          !runningState.error &&
          groups.length === 0 && (
            <ColumnNotice>No running reviews.</ColumnNotice>
          )}
        {groups.map((group) => (
          <div key={group.runId}>
            <div className="bg-muted/50 px-2 py-1 text-xs font-semibold">
              {group.runName}
            </div>
            <ul>
              {group.reviews.map((review) => (
                <ReviewRow
                  key={review.id}
                  review={review}
                  selected={review.id === selectedReviewId}
                  onSelect={() => selectReview(review.id)}
                />
              ))}
            </ul>
          </div>
        ))}
      </Column>

      <Column title="Verifications">
        {selectedReviewId === null && (
          <ColumnNotice>Select a review.</ColumnNotice>
        )}
        {selectedReviewId !== null && detailLoading && (
          <div className="flex justify-center py-3">
            <Spinner className="size-4" />
          </div>
        )}
        {selectedReviewId !== null && detailState.error && (
          <Alert variant="destructive" className="m-2">
            <WarningOctagonIcon aria-hidden="true" />
            <AlertDescription>{detailState.error.message}</AlertDescription>
          </Alert>
        )}
        {selectedReviewId !== null &&
          !detailLoading &&
          !detailState.error &&
          detail === null && (
            <ColumnNotice>Review not found.</ColumnNotice>
          )}
        {detail !== null && verifications.length === 0 && (
          <ColumnNotice>No checks recorded yet.</ColumnNotice>
        )}
        {verifications.length > 0 && (
          <ul className="max-h-[70vh] overflow-y-auto">
            {verifications.map((verification) => (
              <VerificationRow
                key={verification.name}
                verification={verification}
                selected={verification.name === selectedVerification}
                onSelect={() => setSelectedVerification(verification.name)}
              />
            ))}
          </ul>
        )}
      </Column>

      <Column title="Checks">
        {selectedReviewId === null && (
          <ColumnNotice>Select a review.</ColumnNotice>
        )}
        {selectedReviewId !== null && detailLoading && (
          <div className="flex justify-center py-3">
            <Spinner className="size-4" />
          </div>
        )}
        {selectedReviewId !== null &&
          !detailLoading &&
          !detailState.error &&
          detail !== null &&
          selectedVerificationRow === null && (
            <ColumnNotice>Select a verification.</ColumnNotice>
          )}
        {selectedVerificationRow !== null && (
          <ChecksColumn
            key={`${detail?.id}/${selectedVerificationRow.name}`}
            verification={selectedVerificationRow}
          />
        )}
      </Column>
    </div>
  );
}
