import { useState, type FormEvent } from 'react';
import {
  ArrowLeftIcon,
  ChartLineUpIcon,
  CloudArrowUpIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import { useMutation, useQuery } from 'urql';
import { Link, useNavigate, useParams } from 'react-router';
import Nav from '../components/Nav';
import { useInertBackground } from '../a11y/useInertBackground';
import { TelemetrySection } from '../components/TelemetrySection';
import { UploadTelemetryDialog } from '../components/UploadTelemetryDialog';
import {
  deleteRunDocument,
  deleteRunPropertyDocument,
  runQuery,
  setRunPropertyDocument,
  updateRunDocument,
  updateRunPropertyDocument,
} from '../api/operations';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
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
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';

function RunInfo() {
  const { runId } = useParams();
  const navigate = useNavigate();

  const [runState, refetchRun] = useQuery({
    query: runQuery,
    variables: { id: runId ?? '' },
  });
  const run = runState.data?.run;

  const [actionError, setActionError] = useState<string | null>(null);
  // Errors for dialog-driven actions render *inside* the dialog: a page-level
  // callout would be hidden behind the overlay.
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
  // The add-property form lives in a dialog behind a small heading button
  // (Mark's demo pass, 2026-12-08): it was a card permanently on screen;
  // the table above it is the everyday view, adding a property is not.
  const [addPropOpen, setAddPropOpen] = useState(false);

  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    value: string;
  } | null>(null);
  const [editValue, setEditValue] = useState('');
  const [, updateProperty] = useMutation(updateRunPropertyDocument);

  const [, deleteProperty] = useMutation(deleteRunPropertyDocument);

  // The page behind any open dialog goes inert (native-modal semantics).
  useInertBackground(
    renameOpen || deleteOpen || editing !== null || uploadOpen || addPropOpen,
  );

  const submitRename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!run) return;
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
    refetchRun();
  };

  const submitDeleteRun = async () => {
    if (!run) return;
    setDialogError(null);
    setSubmitting(true);
    const result = await deleteRun({ id: run.id });
    setSubmitting(false);
    if (result.error) {
      setDialogError(result.error.message);
      return;
    }
    navigate('/');
  };

  const submitAddProperty = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!run) return;
    // The form lives in a dialog now: errors render INSIDE it (the
    // dialogError pattern — a page-level callout would hide behind the
    // overlay).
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
    refetchRun();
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
    refetchRun();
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
    refetchRun();
  };

  return (
    <>
      <Nav />
      <main className="mx-auto w-full max-w-[1020px] px-4 pt-6 pb-12">
        <Link
          to="/"
          className="mb-3 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" />
          All runs
        </Link>

        {runState.fetching && <Spinner />}
        {runState.error && (
          <Alert variant="destructive">
            <WarningOctagonIcon aria-hidden="true" />
            <AlertDescription>{runState.error.message}</AlertDescription>
          </Alert>
        )}

        {!runState.fetching && !runState.error && !run && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MagnifyingGlassIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>Run not found</EmptyTitle>
              <EmptyDescription>
                This run does not exist (or was deleted).
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" onClick={() => navigate('/')}>
                All runs
              </Button>
            </EmptyContent>
          </Empty>
        )}

        {!runState.fetching && !runState.error && run && (
          <>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  {run.name}
                </h1>
                <p className="mt-0.5 text-muted-foreground">
                  {run.system ? `System: ${run.system.name}` : 'No system'}
                  {' · '}Created {new Date(run.createdAt).toLocaleString()}
                  {' · '}Updated {new Date(run.updatedAt).toLocaleString()}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setUploadOpen(true)}>
                  <CloudArrowUpIcon
                    aria-hidden="true"
                    data-icon="inline-start"
                  />
                  Upload telemetry
                </Button>
                {/* The Explore jump moved HERE (Mark's demo pass,
                    2026-12-08: "move the explore timeseries to the top of
                    the run") — it used to sit at the bottom of the Telemetry
                    section, only once jobs existed. Top-of-page, always
                    available: Explore scopes to this run either way (an
                    empty tree is a valid landing). */}
                <Button variant="outline" asChild>
                  <Link to={`/explore?run=${run.id}`}>
                    <ChartLineUpIcon
                      aria-hidden="true"
                      data-icon="inline-start"
                    />
                    Explore channels
                  </Link>
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setRenameValue(run.name);
                    setDialogError(null);
                    setRenameOpen(true);
                  }}
                >
                  <PencilSimpleIcon
                    aria-hidden="true"
                    data-icon="inline-start"
                  />
                  Rename
                </Button>
                <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="destructive"
                      onClick={() => setDialogError(null)}
                    >
                      <TrashIcon aria-hidden="true" data-icon="inline-start" />
                      Delete run
                    </Button>
                  </AlertDialogTrigger>
                  {/* Destructive confirmation: alertdialog
                                        semantics; Radix autofocuses the first
                                        focusable control (Cancel — the safe
                                        action); Delete stays put (Modern Web
                                        Guidance). Action prevents its default
                                        close so the async failure path can
                                        render inside the dialog. */}
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle asChild>
                        <h1 className="font-heading text-sm font-medium">
                          Delete run
                        </h1>
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        Delete run <strong>{run?.name}</strong> and all of its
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
                          <Spinner
                            data-icon="inline-start"
                            aria-hidden="true"
                          />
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

            <div className="mt-6 mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold tracking-tight">
                Properties
              </h2>
              {/* The always-on "Set a property" card is gone (Mark's demo
                  pass): a small button opens the dialog instead. */}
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
              <p className="text-muted-foreground">No properties yet.</p>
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

            <UploadTelemetryDialog
              runId={run.id}
              open={uploadOpen}
              onOpenChange={setUploadOpen}
              onUploaded={() => {
                setUploadOpen(false);
                setUploadCount((count) => count + 1);
              }}
            />
          </>
        )}
      </main>

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent
          className="sm:max-w-md"
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle asChild>
              <h1 className="font-heading text-sm font-medium">Rename run</h1>
            </DialogTitle>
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

      <Dialog open={addPropOpen} onOpenChange={setAddPropOpen}>
        <DialogContent
          className="sm:max-w-md"
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle asChild>
              <h1 className="font-heading text-sm font-medium">
                Add property
              </h1>
            </DialogTitle>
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
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle asChild>
              <h1 className="font-heading text-sm font-medium">
                Edit property: {editing?.name}
              </h1>
            </DialogTitle>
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
                {submitting && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default RunInfo;
