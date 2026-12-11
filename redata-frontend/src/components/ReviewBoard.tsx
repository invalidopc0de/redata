import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { useQuery } from 'urql';
import { useNavigate, useSearchParams } from 'react-router';
import {
  ArrowElbowDownRightIcon,
  CaretDownIcon,
  CaretRightIcon,
  CheckCircleIcon,
  MinusCircleIcon,
  WarningIcon,
  WarningOctagonIcon,
  XCircleIcon,
} from '@phosphor-icons/react';
import type {
  AllReviewsQuery,
  CheckStatus,
  ReviewQuery,
  ReviewVerdict,
  VerificationStatus,
} from '@/api/generated/graphql';
import {
  MAX_CHIPS_BEFORE_TOGGLE,
  mergeOffenses,
  offenseJumpHref,
  offenseSpanLabel,
} from '@/api/offenses';
import {
  allReviewsQuery,
  reviewQuery,
  runChannelsQuery,
} from '@/api/operations';
import { formatSpanDuration, formatTagStamp } from '@/api/tags';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { TREE_TOKENS } from '@/components/tree/tokens';
import { cn } from '@/lib/utils';

// The two-pane review board (reviews design amendment A1 — the approved
// mockup, column 1 amended by A4): the left pane lists EVERY review —
// running and complete — grouped by run, newest start first, with a live
// name filter and a row cap; the right pane carries the selected review —
// header (name, status badge, started/running/schema stamp, per-status
// chips, client metadata as a properties grid) over the verifications as
// collapsible sections with their checks nested inside one scroll. Live
// updates by polling (D4): 3s while any review runs, stopped when none
// is — the board is the live surface; the Run info section fetches on
// mount.

// The design's interval (D4). The telemetry columns poll at 2s for jobs
// that settle in seconds; reviews settle in minutes.
const POLL_INTERVAL_MS = 3000;

// A4's addendum: the list shows at most this many review rows, newest
// first, with a visible truncation footer — the cap is never silent. The
// cap applies to review ROWS, not run groups (a group without a visible
// review carries no information).
const MAX_BOARD_ROWS = 100;

// The generated query shapes carry the selected fields; alias them so the
// row components stay readable.
type BoardReviewRow = AllReviewsQuery['reviews'][number];
type DetailReview = NonNullable<ReviewQuery['review']>;
type Verification = DetailReview['verifications'][number];
type Check = Verification['checks'][number];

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

/** The header stamp's instants at the mockup's second precision: the
 * shared formatter's fixed shape ("YYYY-MM-DD HH:MM:SS.ffffff UTC"),
 * truncated before the fraction. */
function formatStampSeconds(iso: string): string {
  const stamp = formatTagStamp(iso);
  return stamp === '—' ? stamp : `${stamp.slice(0, 19)} UTC`;
}

/** A check row's clock: the stamp's HH:MM:SS (UTC) — the mockup's
 * density; the full stamp rides the row's title. */
function formatCheckClock(iso: string): string {
  const stamp = formatTagStamp(iso);
  return stamp === '—' ? stamp : stamp.slice(11, 19);
}

interface CheckCounts {
  total: number;
  pass: number;
  fail: number;
  error: number;
  warning: number;
  skip: number;
}

/** The chip row's counts: a PARTITION of the check rows — fail counts
 * error-severity fails, warning counts warning-severity fails (D3's
 * split), and error/skip/pass take their status. The chips sum to the
 * total (the mockup's arithmetic); no server field computes them. */
function checkCounts(checks: readonly Pick<Check, 'status' | 'severity'>[]): CheckCounts {
  let pass = 0;
  let fail = 0;
  let error = 0;
  let warning = 0;
  let skip = 0;
  for (const c of checks) {
    switch (c.status) {
      case 'PASS':
        pass += 1;
        break;
      case 'FAIL':
        if (c.severity === 'WARNING') warning += 1;
        else fail += 1;
        break;
      case 'ERROR':
        error += 1;
        break;
      case 'SKIP':
        skip += 1;
        break;
    }
  }
  return { total: pass + fail + error + warning + skip, pass, fail, error, warning, skip };
}

/** The section's counting row (the mockup): the total plus the worst
 * bucket — fail, else error, else warning; with none of those, the
 * pass/skip breakdown. */
function countLine(counts: CheckCounts): string {
  const total = `${counts.total} checks`;
  if (counts.fail > 0) return `${total} · ${counts.fail} fail`;
  if (counts.error > 0) return `${total} · ${counts.error} error`;
  if (counts.warning > 0) return `${total} · ${counts.warning} warning`;
  const parts: string[] = [];
  if (counts.pass > 0) parts.push(`${counts.pass} pass`);
  if (counts.skip > 0) parts.push(`${counts.skip} skip`);
  return parts.length > 0 ? `${total} · ${parts.join(' ')}` : total;
}

/** The review's metadata object as [key, value] pairs for the properties
 * grid; non-string values render as JSON. Unparseable or non-object
 * metadata renders nothing (the server validates on write, so this is
 * defense). */
function parseMetadata(raw: string): [string, string][] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [];
  }
  return Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
    key,
    typeof value === 'string' ? value : JSON.stringify(value),
  ]);
}

/** A1's recorded choice: the first verification whose aggregate is fail
 * or error opens by default; failing that, the first verification. */
function defaultOpenVerification(verifications: Verification[]): string | null {
  const preferred = verifications.find(
    (v) => v.status === 'FAIL' || v.status === 'ERROR',
  );
  return (preferred ?? verifications[0])?.name ?? null;
}

function verdictDotTone(verdict: ReviewVerdict | null): string {
  switch (verdict) {
    case 'PASS':
      return 'bg-green-600';
    case 'FAIL':
      return 'bg-destructive';
    default:
      return 'bg-muted-foreground';
  }
}

interface RunGroup {
  runId: string;
  runName: string;
  reviews: BoardReviewRow[];
}

/**
 * The left pane's grouping (D5, amendment A4): every review grouped by
 * run, in first-appearance order — the list arrives newest-first, so the
 * groups order by their newest review and a group with a fresh run leads.
 * The deep-link join D5 needed is gone with A4: the list carries complete
 * reviews too, so a deep-linked review is simply in it.
 */
function groupByRun(reviews: BoardReviewRow[]): RunGroup[] {
  const groups: RunGroup[] = [];
  const byRun = new Map<string, RunGroup>();
  for (const review of reviews) {
    let group = byRun.get(review.runId);
    if (!group) {
      group = { runId: review.runId, runName: review.run.name, reviews: [] };
      byRun.set(review.runId, group);
      groups.push(group);
    }
    group.reviews.push(review);
  }
  return groups;
}

function ReviewRow({
  review,
  selected,
  onSelect,
  nowIso,
}: {
  review: BoardReviewRow;
  selected: boolean;
  onSelect: () => void;
  nowIso: string;
}) {
  const running = review.status === 'RUNNING';
  // Running rows read the elapsed against the current clock (the poll's
  // re-render keeps it fresh); a finished review's duration is fixed.
  const elapsed = running
    ? formatSpanDuration(review.startedAt, nowIso)
    : review.finishedAt
      ? formatSpanDuration(review.startedAt, review.finishedAt)
      : '—';
  const dotLabel = running
    ? 'running'
    : review.verdict
      ? `complete — ${review.verdict.toLowerCase()}`
      : 'complete';
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        className={cn(
          // The unified tree density (A4 addendum): the shared row tokens'
          // 11px labels and zero vertical padding, the tree's 24px row
          // height, and the board's own indent under the group header.
          TREE_TOKENS.row,
          'flex w-full items-center gap-2 min-h-6 pl-5 pr-3 text-left hover:bg-accent',
          selected &&
            'bg-accent font-medium shadow-[inset_2px_0_0_0_var(--primary)]',
        )}
      >
        <span
          className={cn(
            'size-[7px] shrink-0 rounded-full',
            running ? 'bg-amber-500' : verdictDotTone(review.verdict),
          )}
          aria-hidden="true"
        />
        <span className="sr-only">{dotLabel}</span>
        <span className="min-w-0 flex-1 truncate">{review.name}</span>
        {!running && (
          // A complete review always carries its verdict (finishReview
          // requires one); the fallback keeps a finished row reading as
          // finished rather than stalled (A4).
          <VerdictBadge verdict={review.verdict ?? 'INCOMPLETE'} />
        )}
        <span
          className="shrink-0 font-mono text-muted-foreground"
          title={formatTagStamp(review.startedAt)}
        >
          {elapsed}
        </span>
      </button>
    </li>
  );
}

/** One offense chip (A2's D3): the jump glyph, the merged span's label,
 * and the channel. Disabled with a reason when the run carries no such
 * channel — a chip that cannot land is never dead. */
function OffenseChip({
  span,
  runId,
  checkName,
  runName,
  known,
}: {
  span: ReturnType<typeof mergeOffenses>[number];
  runId: string;
  checkName: string;
  runName: string;
  /** False when the run's channel list says the channel is absent; null
   * while the list has not settled (the chip stays live). */
  known: boolean | null;
}) {
  const navigate = useNavigate();
  const disabled = known === false;
  return (
    <button
      type="button"
      disabled={disabled}
      title={
        disabled
          ? `channel "${span.channel}" is not in run "${runName}"`
          : `jump to Explore at ${offenseSpanLabel(span)}`
      }
      onClick={() => navigate(offenseJumpHref(span, runId, checkName))}
      className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-[0.7rem] text-link hover:bg-primary/20 disabled:cursor-not-allowed disabled:border-border disabled:bg-transparent disabled:text-muted-foreground disabled:hover:bg-transparent"
    >
      <ArrowElbowDownRightIcon className="size-3 shrink-0" aria-hidden="true" />
      <span>{offenseSpanLabel(span)}</span>
      <span className="text-muted-foreground">{span.channel}</span>
    </button>
  );
}

function CheckRow({
  check,
  runId,
  runName,
  channelNames,
}: {
  check: Check;
  runId: string;
  runName: string;
  /** The run's channel names while the chip's presence check resolves;
   * null until the list settles. */
  channelNames: Set<string> | null;
}) {
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const uid = useId();
  const merged = useMemo(() => mergeOffenses(check.offenses), [check.offenses]);
  const shown = showAll ? merged : merged.slice(0, MAX_CHIPS_BEFORE_TOGGLE);
  return (
    <div className="border-t border-border first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`check-details-${uid}`}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 py-1.5 pr-4 pl-8 text-left text-xs hover:bg-accent"
      >
        <StatusIcon status={check.status} />
        <span className="max-w-[46%] shrink-0 truncate font-mono">
          {check.check}
        </span>
        {check.severity === 'WARNING' && (
          <Badge variant="outline" className="shrink-0 text-amber-600">
            warning
          </Badge>
        )}
        <span
          className="min-w-0 flex-1 truncate text-muted-foreground"
          title={check.message}
        >
          {check.message}
        </span>
        {check.offenses.length > 0 && (
          // The collapsed count chip (A2's addendum): the RAW total of
          // the stored anchors — merged chips are the expanded row's
          // business; failures stay scannable without expanding.
          <span
            className="shrink-0 rounded-full border border-amber-500/40 px-1.5 py-0.5 text-[0.66rem] text-amber-500"
            title={`${check.offenses.length} offenses recorded`}
          >
            {check.offenses.length} offense
            {check.offenses.length === 1 ? '' : 's'}
          </span>
        )}
        <span
          className="shrink-0 font-mono text-[0.68rem] text-muted-foreground"
          title={formatTagStamp(check.recordedAt)}
        >
          {formatCheckClock(check.recordedAt)}
        </span>
      </button>
      {/* Always mounted so the toggle's aria-controls never dangles when
          folded (the RunSelectorDialog columns' pattern); `hidden` is the
          collapsed state and keeps the region out of the accessibility
          tree while folded. */}
      <div
        id={`check-details-${uid}`}
        hidden={!open}
        className="border-t border-dashed border-border bg-muted/30 py-2 pr-4 pl-12 text-xs"
      >
        <p className="mb-1.5">{check.message}</p>
        {check.details !== null && (
          <pre className="max-h-40 overflow-auto rounded border border-border bg-muted p-2 font-mono text-[0.7rem] text-muted-foreground">
            {formatJson(check.details)}
          </pre>
        )}
        {check.offenses.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[0.68rem] tracking-wide text-muted-foreground uppercase">
              offenses
            </span>
            {shown.map((span, index) => (
              <OffenseChip
                key={`${span.from}-${index}`}
                span={span}
                runId={runId}
                checkName={check.check}
                runName={runName}
                known={
                  channelNames === null
                    ? null
                    : channelNames.has(span.channel)
                }
              />
            ))}
            {merged.length > MAX_CHIPS_BEFORE_TOGGLE && (
              <button
                type="button"
                onClick={() => setShowAll(!showAll)}
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[0.68rem] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {showAll
                  ? 'show fewer'
                  : `show all (${merged.length})`}
              </button>
            )}
          </div>
        )}
        {check.offensesTruncated > 0 && (
          <p className="mt-1.5 text-muted-foreground">
            {check.offensesTruncated} more offenses truncated at record
            time
          </p>
        )}
      </div>
    </div>
  );
}

function VerificationSection({
  verification,
  open,
  onToggle,
  runId,
  runName,
  channelNames,
}: {
  verification: Verification;
  open: boolean;
  onToggle: () => void;
  runId: string;
  runName: string;
  channelNames: Set<string> | null;
}) {
  const uid = useId();
  const counts = checkCounts(verification.checks);
  return (
    <div className="border-b border-border last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`verif-checks-${uid}`}
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-accent"
      >
        {open ? (
          <CaretDownIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        ) : (
          <CaretRightIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        )}
        <StatusIcon status={verification.status} />
        <span className="truncate font-semibold">{verification.name}</span>
        <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
          {countLine(counts)}
        </span>
      </button>
      <div id={`verif-checks-${uid}`} hidden={!open}>
        {verification.checks.map((check, index) => (
          <CheckRow
            key={`${check.check}-${check.recordedAt}-${index}`}
            check={check}
            runId={runId}
            runName={runName}
            channelNames={channelNames}
          />
        ))}
      </div>
    </div>
  );
}

function PaneNotice({ children }: { children: ReactNode }) {
  return <p className="px-4 py-3 text-xs text-muted-foreground">{children}</p>;
}

/**
 * The right pane's content for ONE review — keyed by the review id in
 * the board, so switching reviews remounts it and the section-expansion
 * state starts from A1's default (the first fail/error verification,
 * else the first) while a poll's refetch of the SAME review preserves
 * whatever the reader opened.
 */
function ReviewDetail({
  detail,
  nowIso,
}: {
  detail: DetailReview;
  nowIso: string;
}) {
  const [openVerifications, setOpenVerifications] =
    useState<ReadonlySet<string>>(() => {
      const preferred = defaultOpenVerification(detail.verifications);
      return preferred === null ? new Set() : new Set([preferred]);
    });
  const counts = checkCounts(
    detail.verifications.flatMap((v) => v.checks),
  );
  const properties = parseMetadata(detail.metadata);

  // The offense chips' presence check (A2's D3): a chip for a channel the
  // run does not carry is disabled with a reason, never dead. The run's
  // channels load only when some check actually carries offenses — the
  // common review pays nothing for them.
  const needsChannels = detail.verifications.some((v) =>
    v.checks.some((c) => c.offenses.length > 0),
  );
  const [channelsState] = useQuery({
    query: runChannelsQuery,
    variables: { runId: detail.runId },
    pause: !needsChannels,
  });
  const channelNames =
    channelsState.data === undefined
      ? null
      : new Set(channelsState.data.runChannels.map((c) => c.name));
  const running = detail.status === 'RUNNING';
  const duration = running
    ? formatSpanDuration(detail.startedAt, nowIso)
    : detail.finishedAt
      ? formatSpanDuration(detail.startedAt, detail.finishedAt)
      : '—';
  const stamp = running
    ? `started ${formatStampSeconds(detail.startedAt)} · running ${duration} · schema v${detail.schemaVersion}`
    : `started ${formatStampSeconds(detail.startedAt)} · ran ${duration} · schema v${detail.schemaVersion}`;

  return (
    <>
      <header className="shrink-0 border-b border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-base font-semibold tracking-tight">
            {detail.name}
          </h2>
          {running ? (
            <Badge variant="outline" className="gap-1.5 text-amber-600">
              <span
                className="size-1.5 rounded-full bg-amber-500"
                aria-hidden="true"
              />
              Running
            </Badge>
          ) : (
            detail.verdict && <VerdictBadge verdict={detail.verdict} />
          )}
          <span className="ml-auto font-mono text-xs text-muted-foreground">
            {stamp}
          </span>
        </div>
        {counts.total > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Badge variant="outline">
              <b>{counts.total}</b> checks
            </Badge>
            {counts.pass > 0 && (
              <Badge variant="outline" className="text-green-600">
                <b>{counts.pass}</b> pass
              </Badge>
            )}
            {counts.fail > 0 && (
              <Badge variant="outline" className="text-destructive">
                <b>{counts.fail}</b> fail
              </Badge>
            )}
            {counts.error > 0 && (
              <Badge variant="outline" className="text-orange-500">
                <b>{counts.error}</b> error
              </Badge>
            )}
            {counts.warning > 0 && (
              <Badge variant="outline" className="text-amber-600">
                <b>{counts.warning}</b> warning
              </Badge>
            )}
            {counts.skip > 0 && (
              <Badge variant="outline" className="text-muted-foreground">
                <b>{counts.skip}</b> skip
              </Badge>
            )}
          </div>
        )}
        {properties.length > 0 && (
          <dl className="mt-2.5 grid grid-cols-2 gap-x-5 gap-y-1.5 md:grid-cols-4">
            {properties.map(([key, value]) => (
              <div key={key}>
                <dt className="text-[0.68rem] tracking-wide text-muted-foreground uppercase">
                  {key}
                </dt>
                <dd className="truncate text-xs" title={value}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {detail.verifications.length === 0 ? (
          <PaneNotice>No checks recorded yet.</PaneNotice>
        ) : (
          detail.verifications.map((verification) => (
            <VerificationSection
              key={verification.name}
              verification={verification}
              open={openVerifications.has(verification.name)}
              runId={detail.runId}
              runName={detail.run.name}
              channelNames={channelNames}
              onToggle={() =>
                setOpenVerifications((prev) => {
                  const next = new Set(prev);
                  if (next.has(verification.name)) {
                    next.delete(verification.name);
                  } else {
                    next.add(verification.name);
                  }
                  return next;
                })
              }
            />
          ))
        )}
      </div>
    </>
  );
}

/**
 * The /reviews board (amendment A1, column 1 amended by A4). The URL
 * carries the selected review (?review=<id>) so a selection is deep-linkable
 * and shareable; with no selection the board auto-selects the most recent
 * running review (CR-r1-1's landing, under A4's newest-first list). The
 * list carries every review — running and complete — filtered live by name
 * and capped at MAX_BOARD_ROWS. Polling runs while any review is running
 * and refetches both queries, so a check recorded elsewhere lands in the
 * open sections without a manual refresh; a transient poll error keeps the
 * last good read (the telemetry columns' rule) and never ends polling.
 */
export function ReviewBoard() {
  const [searchParams, setSearchParams] = useSearchParams();
  // An empty ?review= is no selection (the detail query must never run
  // with id '').
  const selectedReviewId = searchParams.get('review') || null;

  const [listState, refetchList] = useQuery({
    query: allReviewsQuery,
  });
  const allReviews = useMemo(
    () => (listState.data?.reviews ?? []) as BoardReviewRow[],
    [listState.data],
  );
  const lastGoodList = useRef(allReviews);
  useEffect(() => {
    if (!listState.error && listState.data) {
      lastGoodList.current = allReviews;
    }
  }, [listState.error, listState.data, allReviews]);
  const reviews = listState.error ? lastGoodList.current : allReviews;

  // A4's filter: live as typed, case-insensitive substring over the review
  // name or the run name; groups with no match collapse out of the list.
  const [filter, setFilter] = useState('');
  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (needle === '') return reviews;
    return reviews.filter(
      (review) =>
        review.name.toLowerCase().includes(needle) ||
        review.run.name.toLowerCase().includes(needle),
    );
  }, [reviews, filter]);

  // The board's landing state (US-review.board's AC, under A4's
  // newest-first list): the most recently started RUNNING review — what a
  // live-ops board lands on — and, with none running, the newest review
  // overall, the list's first row. The selection lands in the URL
  // (replace, not push: the auto-selection is where the board lands, not
  // a navigation the back button should unwind), so every downstream
  // reader — the detail query, the aria-current pins — sees one source of
  // truth, and the landing address is shareable like any selection's.
  useEffect(() => {
    if (selectedReviewId !== null) return;
    // Wait for the list to settle: a loading board has nothing to select.
    if (listState.fetching && !listState.data) return;
    const first =
      reviews.find((review) => review.status === 'RUNNING') ?? reviews[0];
    if (!first) return;
    const next = new URLSearchParams(searchParams);
    next.set('review', first.id);
    setSearchParams(next, { replace: true });
  }, [
    selectedReviewId,
    reviews,
    listState.fetching,
    listState.data,
    searchParams,
    setSearchParams,
  ]);

  const [detailState, refetchDetail] = useQuery({
    query: reviewQuery,
    variables: { id: selectedReviewId ?? '' },
    pause: selectedReviewId === null,
  });
  const detail = (detailState.data?.review ?? null) as DetailReview | null;

  const anyRunning = reviews.some((review) => review.status === 'RUNNING');
  useEffect(() => {
    if (!anyRunning) return;
    const id = window.setInterval(() => {
      void refetchList();
      // The paused detail query (no selection) must not be refetched:
      // urql's refetch bypasses pause, so an unguarded tick would fire a
      // doomed review(id: "") request every interval per open board.
      if (selectedReviewId !== null) void refetchDetail();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [anyRunning, selectedReviewId, refetchList, refetchDetail]);

  const selectReview = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('review', id);
    setSearchParams(next);
  };

  // Elapsed reads off the current clock at render time: the poll's
  // re-render (D4) keeps running rows fresh; a settled board's durations
  // are fixed anyway.
  const nowIso = new Date().toISOString();

  // The cap (A4 addendum): the filter applies first, then the newest 100
  // review rows; the footer names the overflow so the cap is never
  // silent. Grouping the capped rows keeps the group order (each group's
  // newest review leads) intact.
  const visible = filtered.slice(0, MAX_BOARD_ROWS);
  const groups = groupByRun(visible);
  const listLoading = listState.fetching && !listState.data;
  const detailLoading =
    selectedReviewId !== null && detailState.fetching && !detailState.data;

  return (
    <div className="flex min-h-0 w-full">
      <aside
        aria-label="Review list"
        className="w-[290px] shrink-0 overflow-y-auto border-r border-border bg-card"
      >
        {/* A4 retires the visible "Running reviews" title: the list now
            carries complete reviews too, and the runs page carries no
            section title — the aside's accessible name stays for screen
            readers, and the filter box is the list's only chrome. */}
        <div className="border-b border-border px-3 py-2">
          <Input
            type="search"
            aria-label="Filter reviews"
            placeholder="Filter by review or run…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="h-7 text-xs"
          />
        </div>
        {listLoading && (
          <div className="flex justify-center py-3">
            <Spinner className="size-4" />
          </div>
        )}
        {listState.error && (
          <Alert variant="destructive" className="m-2">
            <WarningOctagonIcon aria-hidden="true" />
            <AlertDescription>{listState.error.message}</AlertDescription>
          </Alert>
        )}
        {!listLoading && !listState.error && reviews.length === 0 && (
          <PaneNotice>No reviews.</PaneNotice>
        )}
        {!listLoading &&
          !listState.error &&
          reviews.length > 0 &&
          filtered.length === 0 && (
            <PaneNotice>No reviews match "{filter.trim()}".</PaneNotice>
          )}
        {groups.map((group) => (
          <div key={group.runId}>
            <div className="px-3 pt-2 pb-1 text-xs text-muted-foreground">
              {group.runName}
            </div>
            <ul>
              {group.reviews.map((review) => (
                <ReviewRow
                  key={review.id}
                  review={review}
                  selected={review.id === selectedReviewId}
                  onSelect={() => selectReview(review.id)}
                  nowIso={nowIso}
                />
              ))}
            </ul>
          </div>
        ))}
        {filtered.length > MAX_BOARD_ROWS && (
          <p className="px-3 py-2 text-[11px] text-muted-foreground">
            showing {MAX_BOARD_ROWS} of {filtered.length} — refine with the
            filter
          </p>
        )}
      </aside>

      <section
        aria-label="Review detail"
        className="flex min-w-0 flex-1 flex-col"
      >
        {selectedReviewId === null && (
          <PaneNotice>Select a review.</PaneNotice>
        )}
        {selectedReviewId !== null && detailLoading && (
          <div className="flex justify-center py-6">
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
          detail === null && <PaneNotice>Review not found.</PaneNotice>}
        {detail !== null && (
          <ReviewDetail key={detail.id} detail={detail} nowIso={nowIso} />
        )}
      </section>
    </div>
  );
}
