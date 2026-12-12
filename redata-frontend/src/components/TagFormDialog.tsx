import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from 'urql';
import { PlusIcon, TrashIcon, WarningOctagonIcon } from '@phosphor-icons/react';
import {
  createAnnotationDocument,
  updateAnnotationDocument,
} from '@/api/operations';
import type { Tag } from '@/api/tags';
import { useInertBackground } from '@/a11y/useInertBackground';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';

/** One metadata editor row: the ordered k/v pairs (design D4). */
interface MetadataRow {
  key: string;
  value: string;
}

interface TagFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The tag being edited (design D6: the same form, prefilled); null
   *  creates. The anchor is immutable after placement — the update
   *  mutation carries name and metadata only. */
  editing: Tag | null;
  /** The anchor the placement gesture resolved (epoch ms): a point when
   *  endMs is null, a span when set. Ignored while editing. */
  anchor: { startMs: number; endMs: number | null } | null;
  /** The tag's run (placement: the row's run; edit: the tag's run). */
  runId: string;
  /** The channels the picker offers — the row's channels (design D4: the
   *  link defaults to nothing, with the row's channels offered). */
  channels: { id: string; name: string }[];
  /** Called after a successful save: the parent bumps the tags revision
   *  (every surface refetches) and closes the dialog. */
  onSaved: () => void;
  /** The plot-notice idiom for the server's rejections (REQ-ann.create):
   *  the form's error line shows the reason AND it is announced. */
  onNotice: (message: string) => void;
}

/**
 * The tag placement/edit form (annotations design D4/D6): name (required
 * — the server is the validator, so its rejection surfaces verbatim in
 * the error line), the ordered key/value editor (insertion order; no
 * reorder control in v1 — the PDR's third decision), and the optional
 * channel picker (defaults to nothing). Creation carries the placement
 * gesture's anchor; editing prefills name and metadata.
 */
export function TagFormDialog({
  open,
  onOpenChange,
  editing,
  anchor,
  runId,
  channels,
  onSaved,
  onNotice,
}: TagFormDialogProps) {
  useInertBackground(open);
  const [name, setName] = useState('');
  const [rows, setRows] = useState<MetadataRow[]>([]);
  const [channelId, setChannelId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [, createAnnotation] = useMutation(createAnnotationDocument);
  const [, updateAnnotation] = useMutation(updateAnnotationDocument);

  // Prefill on open (design D6: edit opens the same form prefilled);
  // creation starts blank — the anchor rides the placement, not the form.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    setName(editing?.name ?? '');
    setRows(
      editing
        ? editing.metadata.map((kv) => ({ key: kv.key, value: kv.value }))
        : [],
    );
    setChannelId(editing?.channelId ?? '');
  }, [open, editing]);

  // Children mode keeps no label registry, so both pickers resolve the
  // trigger's label from the value: the sentinel reads as its item's
  // text, a channel as its name.
  const channelLabel = (v: string): string =>
    v === 'none'
      ? 'Run-level (no channel)'
      : channels.find((channel) => channel.id === v)?.name ?? v;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    // Rows where neither side was filled are dropped — a row the user
    // added and left empty is not metadata. One-sided rows ride as given
    // (the key set is open).
    const metadata = rows
      .filter((row) => row.key !== '' || row.value !== '')
      .map((row) => ({ key: row.key, value: row.value }));
    const result = editing
      ? await updateAnnotation({ id: editing.id, name, metadata })
      : await createAnnotation({
          input: {
            runId,
            // The gesture's epoch-ms anchor, rendered the way every wire
            // timestamp rides: RFC3339 with fraction (the server parses
            // any fraction; storage keeps microsecond precision).
            start:
              anchor !== null ? new Date(anchor.startMs).toISOString() : '',
            end:
              anchor !== null && anchor.endMs !== null
                ? new Date(anchor.endMs).toISOString()
                : undefined,
            channelId: channelId || undefined,
            name,
            metadata,
          },
        });
    setSubmitting(false);
    if (result.error) {
      // The server's rejection, verbatim (REQ-ann.create) — the error
      // line shows it AND the plot-notice idiom announces it.
      setError(result.error.message);
      onNotice(result.error.message);
      return;
    }
    onSaved();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        // Draft is preserved on error/dismiss; outside clicks never close
        // the form — Esc and the controls do (the NewRunAction lifecycle).
        if (!next && details.reason === 'outside-press') return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit tag' : 'New tag'}</DialogTitle>
          <DialogDescription className="sr-only">
            Name the tag and, optionally, bind it to a channel.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup className="gap-3">
            <Field>
              <FieldLabel htmlFor="tag-name">Name</FieldLabel>
              <Input
                id="tag-name"
                name="name"
                placeholder="max Q"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <fieldset className="grid gap-1.5">
              <legend className="text-sm font-medium">Metadata</legend>
              {rows.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  No metadata — ordered key/value pairs, insertion order.
                </p>
              )}
              {rows.map((row, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <Input
                    aria-label={`Metadata key ${i + 1}`}
                    placeholder="key"
                    className="flex-1"
                    value={row.key}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r, j) =>
                          j === i ? { ...r, key: e.target.value } : r,
                        ),
                      )
                    }
                  />
                  <Input
                    aria-label={`Metadata value ${i + 1}`}
                    placeholder="value"
                    className="flex-1"
                    value={row.value}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r, j) =>
                          j === i ? { ...r, value: e.target.value } : r,
                        ),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove metadata pair ${i + 1}`}
                    onClick={() =>
                      setRows((prev) => prev.filter((_, j) => j !== i))
                    }
                  >
                    <TrashIcon aria-hidden="true" className="size-3" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={() =>
                  setRows((prev) => [...prev, { key: '', value: '' }])
                }
              >
                <PlusIcon aria-hidden="true" data-icon="inline-start" />
                Add pair
              </Button>
            </fieldset>
            <Field>
              <FieldLabel htmlFor="tag-channel">Channel</FieldLabel>
              {editing ? (
                <>
                  {/* The link is immutable after placement: the update
                      mutation carries name and metadata only (design D2),
                      so the picker shows the current link, disabled. */}
                  <FieldDescription id="tag-channel-hint">
                    Immutable after placement.
                  </FieldDescription>
                  <Select
                    value={channelId || 'none'}
                    disabled
                    itemToStringLabel={channelLabel}
                  >
                    <SelectTrigger
                      id="tag-channel"
                      aria-describedby="tag-channel-hint"
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="none">
                          Run-level (no channel)
                        </SelectItem>
                        {channels.map((channel) => (
                          <SelectItem key={channel.id} value={channel.id}>
                            {channel.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </>
              ) : (
                <Select
                  value={channelId || 'none'}
                  onValueChange={(v) =>
                    setChannelId(v !== null && v !== 'none' ? v : '')
                  }
                  itemToStringLabel={channelLabel}
                >
                  <SelectTrigger id="tag-channel" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="none">
                        Run-level (no channel)
                      </SelectItem>
                      {channels.map((channel) => (
                        <SelectItem key={channel.id} value={channel.id}>
                          {channel.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
            </Field>
            {error && (
              <Alert variant="destructive">
                <WarningOctagonIcon aria-hidden="true" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>
          <DialogFooter className="mt-3">
            <DialogClose
              render={<Button type="button" variant="outline">Cancel</Button>}
            />
            <Button type="submit" disabled={submitting}>
              {submitting && <Spinner aria-hidden="true" className="size-3" />}
              {editing ? 'Save tag' : 'Place tag'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
