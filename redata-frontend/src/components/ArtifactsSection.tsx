import { useRef, useState } from 'react';
import { useQuery } from 'urql';
import {
  ArticleIcon,
  TableIcon,
  VideoCameraIcon,
} from '@phosphor-icons/react';
import type { ArtifactsQuery } from '@/api/generated/graphql';
import { artifactsQuery, usersQuery } from '@/api/operations';
import { formatBytes } from '@/api/timeseries';
import { formatTagStamp } from '@/api/tags';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

// The run details Artifacts section (artifacts design D7 — the approved
// mockup's shape): rows of name, size, upload stamp, uploader, and a
// download action; an in-flight row with progress and a cancel; the
// drag-drop affordance beside the Upload button. Upload and download ride
// REST (D2), so the section's writes are fetches and the list refetches
// after them. Progress comes from XHR's upload channel — fetch cannot
// read upload progress in the browser — and cancel aborts the request,
// which leaves no row behind (the server writes the row only on
// completion).

type ArtifactRow = ArtifactsQuery['artifacts'][number];

interface Upload {
  /** Local key: several uploads may run at once, and two files may share
   * a name. */
  key: string;
  name: string;
  total: number;
  received: number;
  state: 'uploading' | 'error';
  error?: string;
  xhr: XMLHttpRequest;
}

let uploadCounter = 0;

/** The row's icon by kind (the mockup's document / video / table glyphs):
 * the stored content type first, the name's extension as the fallback. */
function kindIcon(artifact: ArtifactRow) {
  const contentType = artifact.contentType ?? '';
  const name = artifact.name.toLowerCase();
  if (contentType.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/.test(name)) {
    return VideoCameraIcon;
  }
  if (contentType.includes('csv') || /\.(csv|tsv)$/.test(name)) {
    return TableIcon;
  }
  return ArticleIcon;
}

/** The row's stamp at the mockup's minute precision ("2026-12-12 09:14
 * UTC"); the shared formatter's fixed shape, truncated before the
 * seconds. */
function formatMinuteStamp(iso: string): string {
  const stamp = formatTagStamp(iso);
  return stamp === '—' ? stamp : `${stamp.slice(0, 16)} UTC`;
}

function ArtifactRowItem({
  artifact,
  uploader,
}: {
  artifact: ArtifactRow;
  uploader: string;
}) {
  const Icon = kindIcon(artifact);
  return (
    <li className="flex items-center gap-3 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span
        className="max-w-[38%] shrink-0 truncate font-mono"
        title={artifact.name}
      >
        {artifact.name}
      </span>
      <span className="w-20 shrink-0 text-right font-mono text-muted-foreground">
        {formatBytes(artifact.sizeBytes)}
      </span>
      <span
        className="shrink-0 font-mono text-muted-foreground"
        title={formatTagStamp(artifact.uploadedAt)}
      >
        {formatMinuteStamp(artifact.uploadedAt)}
      </span>
      <span
        className="min-w-0 flex-1 truncate text-muted-foreground"
        title={uploader}
      >
        {uploader}
      </span>
      <a
        href={`/api/v1/artifacts/${artifact.id}`}
        download={artifact.name}
        className={buttonVariants({ variant: 'outline', size: 'sm' })}
      >
        Download
      </a>
    </li>
  );
}

function UploadRow({
  upload,
  onCancel,
  onDismiss,
}: {
  upload: Upload;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  const percent =
    upload.total > 0 ? Math.floor((upload.received / upload.total) * 100) : 0;
  return (
    <li className="flex items-center gap-3 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs">
      <ArticleIcon
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <span className="max-w-[38%] shrink-0 truncate font-mono" title={upload.name}>
        {upload.name}
      </span>
      {upload.state === 'error' ? (
        <>
          {/* D5: the server's reason rides the row verbatim. */}
          <span role="alert" className="min-w-0 flex-1 text-destructive">
            {upload.error}
          </span>
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        </>
      ) : (
        <>
          <div role="status" className="min-w-0 flex-1">
            <div className="h-1.5 w-full overflow-hidden rounded bg-muted">
              <div
                className="h-full bg-primary"
                style={{ width: `${percent}%` }}
              />
            </div>
            <div className="mt-0.5 font-mono text-[0.68rem] text-muted-foreground">
              uploading… {formatBytes(upload.received)} of{' '}
              {formatBytes(upload.total)} · {percent}%
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        </>
      )}
    </li>
  );
}

interface ArtifactsSectionProps {
  runId: string;
}

/**
 * The Artifacts section of the run details pane (artifacts design D7):
 * the mockup's header (count + total size, Upload button, hint line), the
 * artifact rows, the in-flight upload rows, and the drop zone. The empty
 * state names what artifacts are for — the section's only onboarding.
 */
export function ArtifactsSection({ runId }: ArtifactsSectionProps) {
  const [state, refetch] = useQuery({
    query: artifactsQuery,
    variables: { runId },
  });
  const [usersState] = useQuery({ query: usersQuery });
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const artifacts = state.data?.artifacts ?? [];
  const totalBytes = artifacts.reduce((sum, a) => sum + a.sizeBytes, 0);

  // The uploader column shows the email behind the stored subject (the
  // mockup's rows); a subject the users list no longer carries falls
  // back to the subject itself.
  const emails = new Map<string, string>(
    (usersState.data?.users ?? []).map((u) => [u.subject, u.email]),
  );
  const uploaderOf = (subject: string) => emails.get(subject) ?? subject;

  const patchUpload = (key: string, patch: Partial<Upload>) => {
    setUploads((prev) =>
      prev.map((u) => (u.key === key ? { ...u, ...patch } : u)),
    );
  };

  const failUpload = (key: string, reason: string) => {
    patchUpload(key, { state: 'error', error: reason });
  };

  const startUpload = (file: File) => {
    const key = `${Date.now()}-${uploadCounter++}`;
    const xhr = new XMLHttpRequest();
    setUploads((prev) => [
      ...prev,
      {
        key,
        name: file.name,
        total: file.size,
        received: 0,
        state: 'uploading',
        xhr,
      },
    ]);
    const form = new FormData();
    form.append('file', file, file.name);
    xhr.open('POST', `/api/v1/artifacts/${runId}`);
    xhr.upload.onprogress = (event) => {
      patchUpload(key, { received: event.loaded });
    };
    xhr.onload = () => {
      if (xhr.status === 201) {
        setUploads((prev) => prev.filter((u) => u.key !== key));
        void refetch();
        return;
      }
      // D5: the refusal reason rides verbatim — the row's error state.
      let reason = `upload failed (${xhr.status})`;
      try {
        const parsed = JSON.parse(xhr.responseText) as { error?: string };
        if (parsed.error) reason = parsed.error;
      } catch {
        // A non-JSON body keeps the status-shaped reason.
      }
      failUpload(key, reason);
    };
    xhr.onerror = () => failUpload(key, 'upload failed (network error)');
    xhr.onabort = () => {
      // The cancel already removed the row; a late abort is a no-op.
      setUploads((prev) => prev.filter((u) => u.key !== key));
    };
    xhr.send(form);
  };

  // Cancel aborts the request: the server's multipart read fails mid-body
  // and no row is ever written (the row follows the staged bytes).
  const cancelUpload = (upload: Upload) => {
    upload.xhr.abort();
    setUploads((prev) => prev.filter((u) => u.key !== upload.key));
  };

  const dismissUpload = (key: string) => {
    setUploads((prev) => prev.filter((u) => u.key !== key));
  };

  const onFiles = (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) startUpload(file);
  };

  return (
    <section
      aria-label="Artifacts"
      className="border-b border-border px-4 py-3 last:border-b-0"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 className="text-sm font-semibold tracking-tight">Artifacts</h3>
        <span className="text-xs text-muted-foreground">
          {artifacts.length} {artifacts.length === 1 ? 'file' : 'files'} ·{' '}
          {formatBytes(totalBytes)}
        </span>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={() => inputRef.current?.click()}
        >
          Upload artifact
        </Button>
        <span className="text-xs text-muted-foreground">
          report files, videos, test data — raw files kept with the run
        </span>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => {
            onFiles(event.target.files);
            event.target.value = '';
          }}
        />
      </div>

      <div className="mt-2">
        {state.fetching && artifacts.length === 0 && (
          <div className="flex justify-center py-3">
            <Spinner className="size-4" />
          </div>
        )}
        {state.error && (
          <Alert variant="destructive">
            <AlertDescription>{state.error.message}</AlertDescription>
          </Alert>
        )}
        {!state.fetching &&
          !state.error &&
          artifacts.length === 0 &&
          uploads.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No artifacts yet — upload reports, videos, or test data to keep
              them with the run.
            </p>
          )}
        {artifacts.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {artifacts.map((artifact) => (
              <ArtifactRowItem
                key={artifact.id}
                artifact={artifact}
                uploader={uploaderOf(artifact.uploadedBy)}
              />
            ))}
          </ul>
        )}
        {uploads.length > 0 && (
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {uploads.map((upload) => (
              <UploadRow
                key={upload.key}
                upload={upload}
                onCancel={() => cancelUpload(upload)}
                onDismiss={() => dismissUpload(upload.key)}
              />
            ))}
          </ul>
        )}
      </div>

      <div
        role="region"
        aria-label="Artifact drop zone"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          onFiles(event.dataTransfer.files);
        }}
        className={cn(
          'mt-2 rounded-md border border-dashed border-border px-3 py-2 text-center text-xs text-muted-foreground',
          dragging && 'border-primary text-foreground',
        )}
      >
        drop files here to attach them to this run
      </div>
    </section>
  );
}
