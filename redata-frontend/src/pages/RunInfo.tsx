import {useState, type FormEvent} from 'react';
import {
    ArrowLeftIcon,
    MagnifyingGlassIcon,
    PencilSimpleIcon,
    PlusIcon,
    TrashIcon,
    WarningOctagonIcon,
} from '@phosphor-icons/react';
import {useMutation, useQuery} from 'urql';
import {Link, useNavigate, useParams} from 'react-router';
import Nav from '../components/Nav';
import {useInertBackground} from '../a11y/useInertBackground';
import {
    deleteRunDocument,
    deleteRunPropertyDocument,
    runQuery,
    setRunPropertyDocument,
    updateRunDocument,
    updateRunPropertyDocument,
} from '../api/operations';
import {Button} from '@/components/ui/button';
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
import {Field, FieldGroup, FieldLabel} from '@/components/ui/field';
import {Input} from '@/components/ui/input';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from '@/components/ui/empty';
import {Spinner} from '@/components/ui/spinner';
import {Card, CardContent} from '@/components/ui/card';

function RunInfo() {
    const {runId} = useParams();
    const navigate = useNavigate();

    const [runState, refetchRun] = useQuery({query: runQuery, variables: {id: runId ?? ''}});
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

    const [propName, setPropName] = useState('');
    const [propValue, setPropValue] = useState('');
    const [, setProperty] = useMutation(setRunPropertyDocument);

    const [editing, setEditing] = useState<{ id: string; name: string; value: string } | null>(null);
    const [editValue, setEditValue] = useState('');
    const [, updateProperty] = useMutation(updateRunPropertyDocument);

    const [, deleteProperty] = useMutation(deleteRunPropertyDocument);

    // The page behind any open dialog goes inert (native-modal semantics).
    useInertBackground(renameOpen || deleteOpen || editing !== null);

    const submitRename = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!run) return;
        setDialogError(null);
        setSubmitting(true);
        const result = await updateRun({input: {id: run.id, name: renameValue.trim()}});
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
        const result = await deleteRun({id: run.id});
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
        setActionError(null);
        setSubmitting(true);
        const result = await setProperty({
            input: {runId: run.id, name: propName.trim(), value: propValue},
        });
        setSubmitting(false);
        if (result.error) {
            setActionError(result.error.message);
            return;
        }
        setPropName('');
        setPropValue('');
        refetchRun();
    };

    const submitEditProperty = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!editing) return;
        setDialogError(null);
        setSubmitting(true);
        const result = await updateProperty({input: {id: editing.id, value: editValue}});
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
        const result = await deleteProperty({id});
        setSubmitting(false);
        if (result.error) {
            setActionError(result.error.message);
            return;
        }
        refetchRun();
    };

    return (
        <>
            <Nav/>
            <main className="mx-auto w-full max-w-[1020px] px-4 pt-6 pb-12">
                <Link to="/"
                      className="mb-3 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                    <ArrowLeftIcon aria-hidden="true"/>
                    All runs
                </Link>

                {runState.fetching && <Spinner/>}
                {runState.error && (
                    <Alert variant="destructive">
                        <WarningOctagonIcon aria-hidden="true"/>
                        <AlertDescription>{runState.error.message}</AlertDescription>
                    </Alert>
                )}

                {!runState.fetching && !runState.error && !run && (
                    <Empty>
                        <EmptyHeader>
                            <EmptyMedia variant="icon">
                                <MagnifyingGlassIcon aria-hidden="true"/>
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
                                <h1 className="text-2xl font-semibold tracking-tight">{run.name}</h1>
                                <p className="mt-0.5 text-muted-foreground">
                                    {run.system ? `System: ${run.system.name}` : 'No system'}
                                    {' · '}Created {new Date(run.createdAt).toLocaleString()}
                                    {' · '}Updated {new Date(run.updatedAt).toLocaleString()}
                                </p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <Button variant="outline"
                                        onClick={() => {
                                            setRenameValue(run.name);
                                            setDialogError(null);
                                            setRenameOpen(true);
                                        }}>
                                    <PencilSimpleIcon aria-hidden="true" data-icon="inline-start"/>
                                    Rename
                                </Button>
                                <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                                    <AlertDialogTrigger asChild>
                                        <Button variant="destructive"
                                                onClick={() => setDialogError(null)}>
                                            <TrashIcon aria-hidden="true" data-icon="inline-start"/>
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
                                                <h1 className="font-heading text-sm font-medium">Delete run</h1>
                                            </AlertDialogTitle>
                                            <AlertDialogDescription>
                                                Delete run <strong>{run?.name}</strong> and all of
                                                its properties? This cannot be undone.
                                            </AlertDialogDescription>
                                        </AlertDialogHeader>
                                        {dialogError && (
                                            <Alert variant="destructive">
                                                <WarningOctagonIcon aria-hidden="true"/>
                                                <AlertDescription>{dialogError}</AlertDescription>
                                            </Alert>
                                        )}
                                        <AlertDialogFooter>
                                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                                            <AlertDialogAction variant="destructive"
                                                               disabled={submitting}
                                                               onClick={(e) => {
                                                                   e.preventDefault();
                                                                   submitDeleteRun();
                                                               }}>
                                                {submitting && <Spinner data-icon="inline-start"/>}
                                                Delete
                                            </AlertDialogAction>
                                        </AlertDialogFooter>
                                    </AlertDialogContent>
                                </AlertDialog>
                            </div>
                        </div>

                        {actionError && (
                            <Alert variant="destructive">
                                <WarningOctagonIcon aria-hidden="true"/>
                                <AlertDescription>{actionError}</AlertDescription>
                            </Alert>
                        )}

                        <h2 className="mt-6 mb-2 text-lg font-semibold tracking-tight">Properties</h2>
                        {run.properties.length === 0 ? (
                            <p className="text-muted-foreground">No properties yet.</p>
                        ) : (
                            <Table containerProps={{role: 'region', 'aria-label': 'Run properties', tabIndex: 0}}>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead scope="col">Name</TableHead>
                                        <TableHead scope="col">Value</TableHead>
                                        <TableHead scope="col" className="text-right">Actions</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {run.properties.map((property) => (
                                        <TableRow key={property.id}>
                                            <TableCell>{property.name}</TableCell>
                                            <TableCell>{property.value}</TableCell>
                                            <TableCell>
                                                <div className="flex justify-end gap-1">
                                                    <Button variant="ghost" size="icon-sm"
                                                            aria-label={`Edit property ${property.name}`}
                                                            onClick={() => {
                                                                setDialogError(null);
                                                                setEditing({
                                                                    id: property.id,
                                                                    name: property.name,
                                                                    value: property.value,
                                                                });
                                                                setEditValue(property.value);
                                                            }}>
                                                        <PencilSimpleIcon aria-hidden="true"/>
                                                    </Button>
                                                    <Button variant="ghost" size="icon-sm"
                                                            aria-label={`Delete property ${property.name}`}
                                                            onClick={() => removeProperty(property.id)}>
                                                        <TrashIcon aria-hidden="true"/>
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}

                        <Card className="mt-5">
                            <CardContent className="p-3">
                                <form aria-labelledby="set-prop-heading" onSubmit={submitAddProperty}>
                                    <p className="mb-3 text-xs/relaxed">
                                        <strong id="set-prop-heading">Set a property</strong>{' '}
                                        <span className="text-muted-foreground">
                                            Setting an existing name updates its value.
                                        </span>
                                    </p>
                                    <FieldGroup className="flex-row flex-wrap items-end gap-3">
                                        <Field className="min-w-45 flex-1">
                                            <FieldLabel htmlFor="prop-name">Name</FieldLabel>
                                            <Input id="prop-name" name="prop-name" required
                                                   value={propName}
                                                   onChange={(e) => setPropName(e.target.value)}/>
                                        </Field>
                                        <Field className="min-w-45 flex-1">
                                            <FieldLabel htmlFor="prop-value">Value</FieldLabel>
                                            <Input id="prop-value" name="prop-value"
                                                   value={propValue}
                                                   onChange={(e) => setPropValue(e.target.value)}/>
                                        </Field>
                                        <Button type="submit" disabled={submitting}>
                                            {submitting
                                                ? <Spinner data-icon="inline-start"/>
                                                : <PlusIcon aria-hidden="true" data-icon="inline-start"/>}
                                            Set
                                        </Button>
                                    </FieldGroup>
                                </form>
                            </CardContent>
                        </Card>
                    </>
                )}
            </main>

            <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
                <DialogContent className="sm:max-w-md"
                               onInteractOutside={(e) => e.preventDefault()}>
                    <DialogHeader>
                        <DialogTitle asChild>
                            <h1 className="font-heading text-sm font-medium">Rename run</h1>
                        </DialogTitle>
                    </DialogHeader>
                    <form onSubmit={submitRename}>
                        <FieldGroup className="gap-3">
                            {dialogError && (
                                <Alert variant="destructive">
                                    <WarningOctagonIcon aria-hidden="true"/>
                                    <AlertDescription>{dialogError}</AlertDescription>
                                </Alert>
                            )}
                            <Field>
                                <FieldLabel htmlFor="rename-run-name">Name</FieldLabel>
                                <Input id="rename-run-name" name="name" required
                                       value={renameValue}
                                       onChange={(e) => setRenameValue(e.target.value)}/>
                            </Field>
                        </FieldGroup>
                        <DialogFooter className="mt-3">
                            <Button type="button" variant="outline"
                                    onClick={() => setRenameOpen(false)}>
                                Cancel
                            </Button>
                            <Button type="submit" disabled={submitting}>
                                {submitting && <Spinner data-icon="inline-start"/>}
                                Save
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={editing !== null}
                    onOpenChange={(open) => {
                        if (!open) setEditing(null);
                    }}>
                <DialogContent className="sm:max-w-md"
                               onInteractOutside={(e) => e.preventDefault()}>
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
                                    <WarningOctagonIcon aria-hidden="true"/>
                                    <AlertDescription>{dialogError}</AlertDescription>
                                </Alert>
                            )}
                            <Field>
                                <FieldLabel htmlFor="edit-property-value">Value</FieldLabel>
                                <Input id="edit-property-value"
                                       value={editValue}
                                       onChange={(e) => setEditValue(e.target.value)}/>
                            </Field>
                        </FieldGroup>
                        <DialogFooter className="mt-3">
                            <Button type="button" variant="outline"
                                    onClick={() => setEditing(null)}>
                                Cancel
                            </Button>
                            <Button type="submit" disabled={submitting}>
                                {submitting && <Spinner data-icon="inline-start"/>}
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
