import { useState, type FormEvent } from 'react';
import { PlusIcon, WarningOctagonIcon } from '@phosphor-icons/react';
import { useMutation, useQuery } from 'urql';
import { useInertBackground } from '@/a11y/useInertBackground';
import { createRunDocument, systemsQuery } from '@/api/operations';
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
  FieldGroup,
  FieldLabel,
  FieldDescription,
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

/**
 * The New Run action. The run-browser design is silent on creation; the
 * dialog was kept as the only create path (review register at-risk
 * disposition 4), and Mark's live-drive feedback then moved it to the nav
 * — creating a run is reachable from every page, not just the browser. The
 * dialog, its native-validation flow, and its draft-kept-on-error lifecycle
 * are the browser's original, moved whole.
 *
 * A created run dispatches `redata:run-created` on the window: the run
 * browser listens and refreshes its bounded metadata fetch, so the tree
 * and the Recent list show the new run without a reload (the action lives
 * in the nav; the fetch belongs to the page — the event is the decoupled
 * bridge between them).
 */
export function NewRunAction() {
  const [open, setOpen] = useState(false);
  useInertBackground(open);
  const [runName, setRunName] = useState('');
  const [runSystemId, setRunSystemId] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // The systems list fetches with the dialog's first opening, not on mount:
  // the nav rides every page, and a query per page view is chrome cost the
  // pages' query shapes don't ask for.
  const [systemsState] = useQuery({ query: systemsQuery, pause: !open });
  const [, createRun] = useMutation(createRunDocument);
  const systems = systemsState.data?.systems ?? [];

  // Native constraint validation gates submission (required name): the
  // browser blocks the submit, shows its bubble, and focuses the first
  // invalid field — so the button stays enabled.
  const submitNewRun = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreateError(null);
    setSubmitting(true);
    const result = await createRun({
      input: { name: runName.trim(), systemId: runSystemId || undefined },
    });
    setSubmitting(false);
    if (result.error) {
      setCreateError(result.error.message);
      return;
    }
    setOpen(false);
    setRunName('');
    setRunSystemId('');
    window.dispatchEvent(new Event('redata:run-created'));
  };

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden="true" data-icon="inline-start" />
        New Run
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next, details) => {
          // Draft is preserved on error/dismiss; outside clicks never
          // close the form — Esc and the controls do.
          if (!next && details.reason === 'outside-press') return;
          setOpen(next);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New Run</DialogTitle>
            <DialogDescription className="sr-only">
              Create a run: give it a name and, optionally, attach it to a
              system.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitNewRun}>
            <FieldGroup className="gap-3">
              <Field>
                <FieldLabel htmlFor="new-run-name">Name</FieldLabel>
                <Input
                  id="new-run-name"
                  name="name"
                  required
                  placeholder="static fire #1"
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-run-system">System</FieldLabel>
                <FieldDescription id="new-run-system-hint">
                  Optional. Immutable after creation.
                </FieldDescription>
                <Select
                  value={runSystemId || 'none'}
                  onValueChange={(v) =>
                    setRunSystemId(v !== null && v !== 'none' ? v : '')
                  }
                  // Children mode keeps no label registry, so the trigger's
                  // label resolves from the value: the sentinel reads as its
                  // item's text, a pick as the system's name.
                  itemToStringLabel={(v) =>
                    v === 'none'
                      ? 'No system'
                      : systems.find((system) => system.id === v)?.name ?? v
                  }
                >
                  <SelectTrigger
                    id="new-run-system"
                    aria-describedby="new-run-system-hint"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="none">No system</SelectItem>
                      {systems.map((system) => (
                        <SelectItem key={system.id} value={system.id}>
                          {system.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              {createError && (
                <Alert variant="destructive">
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{createError}</AlertDescription>
                </Alert>
              )}
            </FieldGroup>
            <DialogFooter className="mt-3">
              <DialogClose
                render={<Button type="button" variant="outline">Cancel</Button>}
              />
              <Button type="submit" disabled={submitting}>
                {submitting ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <PlusIcon aria-hidden="true" data-icon="inline-start" />
                )}
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
