import { useEffect, useRef, useState, type FormEvent } from 'react';
import { WarningOctagonIcon } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

interface UploadTelemetryDialogProps {
  runId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A job was accepted (202 new, 200 deduped) — parent closes + refetches. */
  onUploaded: () => void;
}

/**
 * Upload-telemetry dialog (US-ts.upload): real file input with an optional
 * time-column override. Slice-1 dialog pattern — focus starts on the file
 * input, Esc/Cancel close when not uploading, errors render INSIDE the
 * dialog as an alert callout with the file selection preserved for retry.
 * A regular dialog, not an alertdialog (nothing destructive).
 */
export function UploadTelemetryDialog({
  runId,
  open,
  onOpenChange,
  onUploaded,
}: UploadTelemetryDialogProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [timeColumn, setTimeColumn] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset transient state whenever the dialog closes (success or cancel);
  // the error path keeps the dialog — and the selected file — open.
  useEffect(() => {
    if (!open) {
      setError(null);
      setTimeColumn('');
      if (fileRef.current) fileRef.current.value = '';
    }
  }, [open]);

  const requestClose = () => {
    if (uploading) return; // controls disable during upload; Esc too
    onOpenChange(false);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    // No file → the native `required` validation blocks submission and
    // focuses the input before this handler ever runs.
    if (!file) return;

    setUploading(true);
    setError(null);
    const body = new FormData();
    body.append('file', file, file.name);
    if (timeColumn.trim()) body.append('timeColumn', timeColumn.trim());
    try {
      const response = await fetch(`/api/v1/runs/${runId}/timeseries`, {
        method: 'POST',
        body,
      });
      if (response.ok) {
        // 202 (new job) or 200 (deduped existing job).
        onUploaded();
        return;
      }
      const data = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      setError(data?.error ?? `Upload failed (HTTP ${response.status}).`);
    } catch {
      setError(
        'Upload failed — network error. The selected file is kept for retry.',
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          onOpenChange(true);
        } else {
          requestClose();
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          // The story's focus rule: focus starts on the file input (Radix
          // would otherwise focus the first tabbable control).
          event.preventDefault();
          fileRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle asChild>
            <h1 className="font-heading text-sm font-medium">
              Upload telemetry
            </h1>
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup className="gap-3">
            {error && (
              <Alert variant="destructive">
                <WarningOctagonIcon aria-hidden="true" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Field>
              <FieldLabel htmlFor="upload-file">File</FieldLabel>
              <Input
                id="upload-file"
                ref={fileRef}
                name="file"
                type="file"
                accept=".parquet"
                required
                disabled={uploading}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="upload-time-column">
                Time column override
              </FieldLabel>
              <p
                id="upload-time-column-hint"
                className="text-xs text-muted-foreground"
              >
                Optional — leave blank to auto-detect the time column (the first
                timestamp column in the file).
              </p>
              <Input
                id="upload-time-column"
                name="timeColumn"
                value={timeColumn}
                onChange={(event) => setTimeColumn(event.target.value)}
                disabled={uploading}
                aria-describedby="upload-time-column-hint"
                placeholder="e.g. timestamp"
                className="mt-1"
              />
            </Field>
          </FieldGroup>
          <DialogFooter className="mt-3">
            <Button
              type="button"
              variant="outline"
              disabled={uploading}
              onClick={requestClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={uploading}>
              {uploading && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Upload
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
