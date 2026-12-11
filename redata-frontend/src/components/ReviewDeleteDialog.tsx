import { useState } from 'react';
import { useMutation, useQuery } from 'urql';
import { WarningOctagonIcon } from '@phosphor-icons/react';
import { deleteReviewDocument, reviewQuery } from '@/api/operations';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Spinner } from '@/components/ui/spinner';

interface ReviewDeleteDialogProps {
  /** The review whose deletion is pending; non-null opens the dialog. */
  review: { id: string; name: string } | null;
  onClose: () => void;
  /** Called after a successful delete: the parent refetches the list and
   * closes the dialog. */
  onDeleted: () => void;
}

/**
 * The review deletion confirmation (reviews design A5): the destructive
 * variant of the confirm idiom, permanent — and the first review mutation
 * that destroys evidence, so the dialog names what is lost: the review,
 * its recorded check count (fetched on open — the list query carries no
 * check rows), and the permanence. The server's rejection (the
 * creator-or-admin gate) shows its reason in the dialog.
 */
export function ReviewDeleteDialog({
  review,
  onClose,
  onDeleted,
}: ReviewDeleteDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [, deleteReview] = useMutation(deleteReviewDocument);

  // The check count rides the review's detail query (the same document
  // the board's detail pane uses); it loads while the dialog opens and
  // the description refines once it lands.
  const [detailState] = useQuery({
    query: reviewQuery,
    variables: { id: review?.id ?? '' },
    pause: review === null,
  });
  const detail = detailState.data?.review;
  const checkCount =
    detail === undefined || detail === null
      ? null
      : detail.verifications.reduce((sum, v) => sum + v.checks.length, 0);

  const submit = async () => {
    if (review === null) return;
    setError(null);
    setSubmitting(true);
    const result = await deleteReview({ id: review.id });
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    onDeleted();
  };

  return (
    <AlertDialog
      open={review !== null}
      onOpenChange={(open) => {
        if (!open) {
          setError(null);
          onClose();
        }
      }}
    >
      {/* Destructive confirmation: alertdialog semantics; Radix autofocuses
          the safe action (Cancel); Delete stays put. Action prevents its
          default close so the async failure path can render inside. */}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle asChild>
            <h2 className="font-heading text-sm font-medium">
              Delete review
            </h2>
          </AlertDialogTitle>
          <AlertDialogDescription>
            Delete review <strong>{review?.name}</strong>?{' '}
            {checkCount === null
              ? 'Its recorded checks are deleted with it.'
              : `Its ${checkCount} recorded check${checkCount === 1 ? '' : 's'} ${checkCount === 1 ? 'is' : 'are'} deleted with it.`}{' '}
            This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <Alert variant="destructive">
            <WarningOctagonIcon aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={submitting}
            onClick={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {submitting && (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            )}
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
