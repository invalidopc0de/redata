import { useState, type FormEvent } from 'react';
import {
  ChartLineUpIcon,
  CloudArrowUpIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import { useMutation } from 'urql';
import { Link } from 'react-router';
import type { RunQuery } from '@/api/generated/graphql';
import { useInertBackground } from '@/a11y/useInertBackground';
import { TelemetrySection } from '@/components/TelemetrySection';
import { ArtifactsSection } from '@/components/ArtifactsSection';
import { ReviewsSection } from '@/components/ReviewsSection';
import { UploadTelemetryDialog } from '@/components/UploadTelemetryDialog';
import {
  deleteRunDocument,
  deleteRunPropertyDocument,
  setRunPropertyDocument,
  updateRunDocument,
  updateRunPropertyDocument,
} from '@/api/operations';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';

type RunDetailData = NonNullable<RunQuery['run']>;

interface RunDetailProps {
  run: RunDetailData;
  /** Bumped after a successful rename/delete so the pane refetches. */
  onRunChanged: () => void;
  /** The run was deleted: the pane clears the selection (the browser's
   * URL loses its run param). */
  onRunDeleted: () => void;
}

/**
 * The run's details, lifted whole from the old standalone RunInfo page
 * (run-browser D4): header actions (upload, the Explore-channels jump,
 * rename, delete), the properties table with its add/edit/delete dialogs,
 * and the telemetry summary. The page chrome (nav, back link, not-found)
 * stays with the browser's detail pane; this component is the run's own
 * content and nothing else.
 */
export function RunDetail({ run, onRunChanged, onRunDeleted }: RunDetailProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  // Errors for dialog-driven actions render *inside* the dialog: a
  // pane-level callout would be hidden behind the overlay.
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [, updateRun] = useMutation(updateRunDocument);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [, deleteRun] = useMutation(deleteRunDocument);

  // Telemetry upload (US-ts.upload): the dialog lives beside the header
  // button; refreshSignal pulls the new job into the Telemetry section.
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadCount, setUploadCount] = useState(0);

  const [propName, setPropName] = useState('');
  const [propValue, setPropValue] = useState('');
  const [, setProperty] = useMutation(setRunPropertyDocument);
  const [addPropOpen, setAddPropOpen] = useState(false);

  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    value: string;
  } | null>(null);
  const [editValue, setEditValue] = useState('');
  const [, updateProperty] = useMutation(updateRunPropertyDocument);

  const [, deleteProperty] = useMutation(deleteRunPropertyDocument);

  // The pane behind any open dialog goes inert (native-modal semantics).
  useInertBackground(
    renameOpen || deleteOpen || editing !== null || uploadOpen || addPropOpen,
  );

  const submitRename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDialogError(null);
    setSubmitting(true);
    const result = await updateRun({
      input: { id: run.id, name: renameValue.trim() },
    });
    setSubmitting(false);
    if (result.error) {
      setDialogError(result.error.message);
      return;
    }
    setRenameOpen(false);
    onRunChanged();
    // The rename changes the run's displayed name: broadcast so the browser
    // invalidates the tree (the pane refetch above only refreshes the detail).
    window.dispatchEvent(new Event('redata:run-changed'));
  };

  const submitDeleteRun = async () => {
    setDialogError(null);
    setSubmitting(true);
    const result = await deleteRun({ id: run.id });
    setSubmitting(false);
    if (result.error) {
      setDialogError(result.error.message);
      return;
    }
    onRunDeleted();
    // The run is gone: broadcast so the browser drops it from the tree.
    window.dispatchEvent(new Event('redata:run-changed'));
  };

  const submitAddProperty = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDialogError(null);
    setSubmitting(true);
    const result = await setProperty({
      input: { runId: run.id, name: propName.trim(), value: propValue },
    });
    setSubmitting(false);
    if (result.error) {
      setDialogError(result.error.message);
      return;
    }
    setAddPropOpen(false);
    setPropName('');
    setPropValue('');
    onRunChanged();
  };

  const submitEditProperty = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editing) return;
    setDialogError(null);
    setSubmitting(true);
    const result = await updateProperty({
      input: { id: editing.id, value: editValue },
    });
    setSubmitting(false);
    if (result.error) {
      setDialogError(result.error.message);
      return;
    }
    setEditing(null);
    onRunChanged();
  };

  const removeProperty = async (id: string) => {
    setActionError(null);
    setSubmitting(true);
    const result = await deleteProperty({ id });
    setSubmitting(false);
    if (result.error) {
      setActionError(result.error.message);
      return;
    }
    onRunChanged();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {/* The run's name heads the detail pane (the page's h1 is the
              browser's own header above). */}
          <h2 className="truncate text-lg font-semibold tracking-tight">
            {run.name}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {run.system ? `System: ${run.system.name}` : 'No system'}
            {' · '}Created {new Date(run.createdAt).toLocaleString()}
            {' · '}Updated {new Date(run.updatedAt).toLocaleString()}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" onClick={() => setUploadOpen(true)}>
            <CloudArrowUpIcon aria-hidden="true" data-icon="inline-start" />
            Upload telemetry
          </Button>
          {/* The Explore jump rides with the run (Mark's demo pass): top of
              the details, always available — Explore scopes to this run
              either way. */}
          <Link
            to={`/explore?run=${run.id}`}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <ChartLineUpIcon aria-hidden="true" data-icon="inline-start" />
            Explore channels
          </Link>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setRenameValue(run.name);
              setDialogError(null);
              setRenameOpen(true);
            }}
          >
            <PencilSimpleIcon aria-hidden="true" data-icon="inline-start" />
            Rename
          </Button>
          <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
            <AlertDialogTrigger
              render={
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setDialogError(null)}
                >
                  <TrashIcon aria-hidden="true" data-icon="inline-start" />
                  Delete run
                </Button>
              }
            />
            {/* Destructive confirmation: alertdialog semantics; the dialog
                autofocuses the first focusable control (Cancel — the safe
                action); Delete stays put. Action prevents its default close
                so the async failure path can render inside the dialog. */}
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete run</AlertDialogTitle>
                <AlertDialogDescription>
                  Delete run <strong>{run.name}</strong> and all of its
                  properties? This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {dialogError && (
                <Alert variant="destructive">
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{dialogError}</AlertDescription>
                </Alert>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={submitting}
                  onClick={(e) => {
                    e.preventDefault();
                    submitDeleteRun();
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
        </div>
      </div>

      {actionError && (
        <Alert variant="destructive">
          <WarningOctagonIcon aria-hidden="true" />
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      <div className="mt-3 mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold tracking-tight">Properties</h3>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setDialogError(null);
            setAddPropOpen(true);
          }}
        >
          <PlusIcon aria-hidden="true" data-icon="inline-start" />
          Add property
        </Button>
      </div>
      {run.properties.length === 0 ? (
        <p className="text-xs text-muted-foreground">No properties yet.</p>
      ) : (
        <Table
          containerProps={{
            role: 'region',
            'aria-label': 'Run properties',
            tabIndex: 0,
          }}
        >
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Name</TableHead>
              <TableHead scope="col">Value</TableHead>
              <TableHead scope="col" className="text-right">
                Actions
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {run.properties.map((property) => (
              <TableRow key={property.id}>
                <TableCell>{property.name}</TableCell>
                <TableCell>{property.value}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Edit property ${property.name}`}
                      onClick={() => {
                        setDialogError(null);
                        setEditing({
                          id: property.id,
                          name: property.name,
                          value: property.value,
                        });
                        setEditValue(property.value);
                      }}
                    >
                      <PencilSimpleIcon aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete property ${property.name}`}
                      onClick={() => removeProperty(property.id)}
                    >
                      <TrashIcon aria-hidden="true" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <TelemetrySection
        runId={run.id}
        onUpload={() => setUploadOpen(true)}
        refreshSignal={uploadCount}
      />

      <ArtifactsSection runId={run.id} />

      <ReviewsSection runId={run.id} />

      <UploadTelemetryDialog
        runId={run.id}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onUploaded={() => {
          setUploadOpen(false);
          setUploadCount((count) => count + 1);
        }}
      />

      <Dialog
        open={renameOpen}
        onOpenChange={(next, details) => {
          // Outside clicks never dismiss the form; Esc and the controls do.
          if (!next && details.reason === 'outside-press') return;
          setRenameOpen(next);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rename run</DialogTitle>
            <DialogDescription className="sr-only">
              Change the run's name.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitRename}>
            <FieldGroup className="gap-3">
              {dialogError && (
                <Alert variant="destructive">
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{dialogError}</AlertDescription>
                </Alert>
              )}
              <Field>
                <FieldLabel htmlFor="rename-run-name">Name</FieldLabel>
                <Input
                  id="rename-run-name"
                  name="name"
                  required
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                />
              </Field>
            </FieldGroup>
            <DialogFooter className="mt-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={addPropOpen}
        onOpenChange={(next, details) => {
          // Outside clicks never dismiss the form; Esc and the controls do.
          if (!next && details.reason === 'outside-press') return;
          setAddPropOpen(next);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add property</DialogTitle>
            <DialogDescription className="sr-only">
              Attach a key/value property to the run.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitAddProperty}>
            <FieldGroup className="gap-3">
              {dialogError && (
                <Alert variant="destructive">
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{dialogError}</AlertDescription>
                </Alert>
              )}
              <Field>
                <FieldLabel htmlFor="add-prop-name">Name</FieldLabel>
                <Input
                  id="add-prop-name"
                  name="prop-name"
                  required
                  value={propName}
                  onChange={(e) => setPropName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="add-prop-value">Value</FieldLabel>
                <Input
                  id="add-prop-value"
                  name="prop-value"
                  value={propValue}
                  onChange={(e) => setPropValue(e.target.value)}
                />
              </Field>
              <p className="text-xs text-muted-foreground">
                Setting an existing name updates its value.
              </p>
            </FieldGroup>
            <DialogFooter className="mt-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setAddPropOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editing !== null}
        onOpenChange={(next, details) => {
          // Outside clicks never dismiss the form; Esc and the controls do.
          if (!next && details.reason === 'outside-press') return;
          if (!next) setEditing(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit property: {editing?.name}</DialogTitle>
            <DialogDescription className="sr-only">
              Change the property's key or value.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitEditProperty}>
            <FieldGroup className="gap-3">
              {dialogError && (
                <Alert variant="destructive">
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{dialogError}</AlertDescription>
                </Alert>
              )}
              <Field>
                <FieldLabel htmlFor="edit-property-value">Value</FieldLabel>
                <Input
                  id="edit-property-value"
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                />
              </Field>
            </FieldGroup>
            <DialogFooter className="mt-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditing(null)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
