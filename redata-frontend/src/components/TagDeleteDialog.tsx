import { useState } from 'react';
import { useMutation } from 'urql';
import { WarningOctagonIcon } from '@phosphor-icons/react';
import { deleteAnnotationDocument } from '@/api/operations';
import type { Tag } from '@/api/tags';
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

interface TagDeleteDialogProps {
  /** The tag whose deletion is pending; non-null opens the dialog. */
  tag: Tag | null;
  onClose: () => void;
  /** Called after a successful delete: the parent bumps the tags revision
   *  (every surface refetches) and closes the dialog. */
  onDeleted: () => void;
  /** The plot-notice idiom for a failed delete (visible AND announced). */
  onNotice: (message: string) => void;
}

/**
 * The tag deletion confirmation (annotations design D6 / REQ-ann.manage):
 * the destructive variant of the confirm idiom, permanent. The dialog is
 * state-driven (no trigger): both the marker popover and the inspector's
 * Tags list open it for their tag.
 */
export function TagDeleteDialog({
  tag,
  onClose,
  onDeleted,
  onNotice,
}: TagDeleteDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [, deleteAnnotation] = useMutation(deleteAnnotationDocument);

  const submit = async () => {
    if (tag === null) return;
    setError(null);
    setSubmitting(true);
    const result = await deleteAnnotation({ id: tag.id });
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message);
      onNotice(result.error.message);
      return;
    }
    onDeleted();
  };

  return (
    <AlertDialog
      open={tag !== null}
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
            <h2 className="font-heading text-sm font-medium">Delete tag</h2>
          </AlertDialogTitle>
          <AlertDialogDescription>
            Delete tag <strong>{tag?.name}</strong>? This cannot be undone.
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
