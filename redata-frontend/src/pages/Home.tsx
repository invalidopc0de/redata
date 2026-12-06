import {useState, type FormEvent} from 'react';
import {
    PlusIcon,
    TrayIcon,
    WarningOctagonIcon,
} from '@phosphor-icons/react';
import {useMutation, useQuery} from 'urql';
import {Link} from 'react-router';
import Nav from '../components/Nav';
import {useInertBackground} from '../a11y/useInertBackground';
import {createRunDocument, runsQuery, systemsQuery} from '../api/operations';
import {Button} from '@/components/ui/button';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {Field, FieldGroup, FieldLabel, FieldDescription} from '@/components/ui/field';
import {Input} from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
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

function Home() {
    const [runsState, refetchRuns] = useQuery({query: runsQuery});
    const [systemsState] = useQuery({query: systemsQuery});

    const [newRunOpen, setNewRunOpen] = useState(false);
    useInertBackground(newRunOpen);
    const [runName, setRunName] = useState('');
    const [runSystemId, setRunSystemId] = useState('');
    const [createError, setCreateError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [, createRun] = useMutation(createRunDocument);

    // Native constraint validation gates submission (required name): the
    // browser blocks the submit, shows its bubble, and focuses the first
    // invalid field — so the button stays enabled (Modern Web Guidance).
    const submitNewRun = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setCreateError(null);
        setSubmitting(true);
        const result = await createRun({
            input: {name: runName.trim(), systemId: runSystemId || undefined},
        });
        setSubmitting(false);
        if (result.error) {
            setCreateError(result.error.message);
            return;
        }
        setNewRunOpen(false);
        setRunName('');
        setRunSystemId('');
        refetchRuns();
    };

    const runs = runsState.data?.runs ?? [];

    return (
        <>
            <Nav/>
            <main className="mx-auto w-full max-w-[1020px] px-4 pt-6 pb-12">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
                    <h1 className="text-2xl font-semibold tracking-tight">Runs</h1>
                    <Button onClick={() => setNewRunOpen(true)}>
                        <PlusIcon aria-hidden="true" data-icon="inline-start"/>
                        New Run
                    </Button>
                </div>

                {runsState.fetching && <Spinner/>}
                {runsState.error && (
                    <Alert variant="destructive">
                        <WarningOctagonIcon aria-hidden="true"/>
                        <AlertDescription>{runsState.error.message}</AlertDescription>
                    </Alert>
                )}

                {!runsState.fetching && !runsState.error && (runs.length === 0 ? (
                    <Empty>
                        <EmptyHeader>
                            <EmptyMedia variant="icon">
                                <TrayIcon aria-hidden="true"/>
                            </EmptyMedia>
                            <EmptyTitle>No runs yet</EmptyTitle>
                            <EmptyDescription>
                                Create the first run to start recording test data.
                            </EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                            <Button onClick={() => setNewRunOpen(true)}>
                                <PlusIcon aria-hidden="true" data-icon="inline-start"/>
                                New Run
                            </Button>
                        </EmptyContent>
                    </Empty>
                ) : (
                    <Table containerProps={{role: 'region', 'aria-label': 'Runs', tabIndex: 0}}>
                        <TableHeader>
                            <TableRow>
                                <TableHead scope="col">Name</TableHead>
                                <TableHead scope="col">System</TableHead>
                                <TableHead scope="col">Created</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {runs.map((run) => (
                                <TableRow key={run.id}>
                                    <TableCell>
                                        <Link to={`/run/${run.id}`}
                                              className="text-link hover:underline">
                                            {run.name}
                                        </Link>
                                    </TableCell>
                                    <TableCell>{run.system?.name ?? '—'}</TableCell>
                                    <TableCell>{new Date(run.createdAt).toLocaleString()}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                ))}
            </main>

            <Dialog open={newRunOpen} onOpenChange={setNewRunOpen}>
                {/* Draft is preserved on error/dismiss; outside clicks never
                    close the form (slice-1 behavior), Esc still does. */}
                <DialogContent className="sm:max-w-md"
                               onInteractOutside={(e) => e.preventDefault()}>
                    <DialogHeader>
                        <DialogTitle asChild>
                            {/* h1: the modal is its own heading scope
                                (Modern Web Guidance; slice-1 titleTagName="h1"). */}
                            <h1 className="font-heading text-sm font-medium">New Run</h1>
                        </DialogTitle>
                    </DialogHeader>
                    <form onSubmit={submitNewRun}>
                        <FieldGroup className="gap-3">
                            <Field>
                                <FieldLabel htmlFor="new-run-name">Name</FieldLabel>
                                <Input id="new-run-name" name="name" required
                                       placeholder="static fire #1"
                                       value={runName}
                                       onChange={(e) => setRunName(e.target.value)}/>
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="new-run-system">System</FieldLabel>
                                {/* Hint above the control so select popups never
                                    cover it (Modern Web Guidance). */}
                                <FieldDescription id="new-run-system-hint">
                                    Optional. Immutable after creation.
                                </FieldDescription>
                                <Select value={runSystemId || 'none'}
                                        onValueChange={(v) => setRunSystemId(v === 'none' ? '' : v)}>
                                    <SelectTrigger id="new-run-system"
                                                   aria-describedby="new-run-system-hint"
                                                   className="w-full">
                                        <SelectValue/>
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectGroup>
                                            <SelectItem value="none">No system</SelectItem>
                                            {(systemsState.data?.systems ?? []).map((system) => (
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
                                    <WarningOctagonIcon aria-hidden="true"/>
                                    <AlertDescription>{createError}</AlertDescription>
                                </Alert>
                            )}
                        </FieldGroup>
                        <DialogFooter className="mt-3">
                            <DialogClose asChild>
                                <Button type="button" variant="outline">Cancel</Button>
                            </DialogClose>
                            <Button type="submit" disabled={submitting}>
                                {submitting
                                    ? <Spinner data-icon="inline-start"/>
                                    : <PlusIcon aria-hidden="true" data-icon="inline-start"/>}
                                Create
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}

export default Home;
