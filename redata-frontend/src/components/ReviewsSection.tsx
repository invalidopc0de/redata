import { useMemo, useState } from 'react';
import { useQuery } from 'urql';
import { Link } from 'react-router';
import { TrashIcon, WarningOctagonIcon } from '@phosphor-icons/react';
import type { ReviewsQuery } from '@/api/generated/graphql';
import { reviewsQuery } from '@/api/operations';
import { formatTagStamp } from '@/api/tags';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { ReviewDeleteDialog } from '@/components/ReviewDeleteDialog';

// The Run info Reviews section (reviews design D6): every review of the
// run, grouped by status — running / complete-pass / complete-fail /
// complete-incomplete — each row deep-linking to the board
// (/reviews?review=<id>). The section fetches on mount; the board is the
// live surface (D4's polling lives there), so a review that settles while
// this page is open refreshes on the next visit.
//
// Amendment A5 adds the deletion control: every row carries a delete
// button opening the confirm dialog (the gate is creator-or-admin, the
// server's refusal surfacing its reason in the dialog — the tag-management
// idiom; the control is not client-gated, as the tag controls are not).

type ReviewRow = ReviewsQuery['reviews'][number];

// The four groups, in render order: the live ones first (a running review
// is what the reader came for), then the verdicts.
const GROUPS: {
  key: string;
  title: string;
  match: (review: ReviewRow) => boolean;
}[] = [
  {
    key: 'running',
    title: 'Running',
    match: (review) => review.status === 'RUNNING',
  },
  {
    key: 'complete-pass',
    title: 'Complete — pass',
    match: (review) =>
      review.status === 'COMPLETE' && review.verdict === 'PASS',
  },
  {
    key: 'complete-fail',
    title: 'Complete — fail',
    match: (review) =>
      review.status === 'COMPLETE' && review.verdict === 'FAIL',
  },
  {
    key: 'complete-incomplete',
    title: 'Complete — incomplete',
    match: (review) =>
      review.status === 'COMPLETE' && review.verdict === 'INCOMPLETE',
  },
];

function VerdictBadge({ review }: { review: ReviewRow }) {
  if (review.status === 'RUNNING') {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        running
        <Spinner className="size-3" aria-hidden="true" />
      </span>
    );
  }
  const verdict = review.verdict?.toLowerCase() ?? 'unknown';
  if (review.verdict === 'FAIL') {
    return (
      <Badge variant="destructive" className="capitalize">
        {verdict}
      </Badge>
    );
  }
  if (review.verdict === 'PASS') {
    return (
      <Badge variant="outline" className="capitalize text-green-600">
        {verdict}
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="capitalize">
      {verdict}
    </Badge>
  );
}

/**
 * The RunInfo Reviews section: grouped review rows deep-linking to the
 * board. Empty when the run has no reviews; the server's loud-reference
 * error (unknown run) surfaces as the section's alert — the run pane
 * resolves runs before rendering this, so it rarely fires.
 */
export function ReviewsSection({ runId }: { runId: string }) {
  const [state, refetch] = useQuery({ query: reviewsQuery, variables: { runId } });
  const reviews = useMemo(() => state.data?.reviews ?? [], [state.data]);
  // The review whose deletion is pending (A5); non-null opens the dialog.
  const [pending, setPending] = useState<ReviewRow | null>(null);

  const loading = state.fetching && !state.data;
  const error = state.error;

  return (
    <section aria-labelledby="reviews-heading" className="mt-6">
      <h2
        id="reviews-heading"
        className="mb-2 text-lg font-semibold tracking-tight"
      >
        Reviews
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
      {!loading && !error && reviews.length === 0 && (
        <p className="text-xs text-muted-foreground">No reviews yet.</p>
      )}

      {!loading &&
        !error &&
        GROUPS.map((group) => {
          const rows = reviews.filter(group.match);
          if (rows.length === 0) return null;
          return (
            <div key={group.key} className="mb-3 last:mb-0">
              <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {group.title}{' '}
                <span className="font-normal">({rows.length})</span>
              </h3>
              <ul className="border border-border bg-card">
                {rows.map((review) => (
                  <li
                    key={review.id}
                    className="flex items-stretch border-b border-border last:border-b-0"
                  >
                    <Link
                      to={`/reviews?review=${review.id}`}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent"
                    >
                      <span className="truncate font-medium">
                        {review.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                        <VerdictBadge review={review} />
                        <span
                          className="truncate"
                          title={formatTagStamp(review.startedAt)}
                        >
                          {formatTagStamp(review.startedAt)}
                        </span>
                      </span>
                    </Link>
                    <button
                      type="button"
                      aria-label={`Delete review ${review.name}`}
                      onClick={() => setPending(review)}
                      className="shrink-0 px-2 text-muted-foreground hover:bg-accent hover:text-destructive"
                    >
                      <TrashIcon className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}

      <ReviewDeleteDialog
        review={pending}
        onClose={() => setPending(null)}
        onDeleted={() => {
          setPending(null);
          void refetch();
        }}
      />
    </section>
  );
}
