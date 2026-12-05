import {useState, type FormEvent} from 'react';
import {
    Button,
    Callout,
    Dialog,
    DialogBody,
    DialogFooter,
    FormGroup,
    HTMLSelect,
    HTMLTable,
    H1,
    InputGroup,
    NonIdealState,
    Spinner,
} from '@blueprintjs/core';
import {IconNames} from '@blueprintjs/icons';
import {useMutation, useQuery} from 'urql';
import {Link} from 'react-router';
import Nav from '../components/Nav';
import {useInertBackground} from '../a11y/useInertBackground';
import {createRunDocument, runsQuery, systemsQuery} from '../api/operations';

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
            <main className="page-main">
                <div className="page-header-row">
                    <H1>Runs</H1>
                    <Button intent="primary" icon={IconNames.PLUS} text="New Run"
                            onClick={() => setNewRunOpen(true)}/>
                </div>

                {runsState.fetching && <Spinner/>}
                {runsState.error && (
                    <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                        {runsState.error.message}
                    </Callout>
                )}

                {!runsState.fetching && !runsState.error && (runs.length === 0 ? (
                    <NonIdealState icon={IconNames.INBOX} title="No runs yet"
                                   description="Create the first run to start recording test data."
                                   action={<Button intent="primary" icon={IconNames.PLUS} text="New Run"
                                                   onClick={() => setNewRunOpen(true)}/>}/>
                ) : (
                    <div role="region" aria-label="Runs" tabIndex={0} className="table-scroll">
                        <HTMLTable compact striped interactive>
                            <thead>
                            <tr>
                                <th>Name</th>
                                <th>System</th>
                                <th>Created</th>
                            </tr>
                            </thead>
                            <tbody>
                            {runs.map((run) => (
                                <tr key={run.id}>
                                    <td><Link to={`/run/${run.id}`}>{run.name}</Link></td>
                                    <td>{run.system?.name ?? '—'}</td>
                                    <td>{new Date(run.createdAt).toLocaleString()}</td>
                                </tr>
                            ))}
                            </tbody>
                        </HTMLTable>
                    </div>
                ))}
            </main>

            <Dialog isOpen={newRunOpen} onClose={() => setNewRunOpen(false)}
                    title="New Run" titleTagName="h1"
                    canOutsideClickClose={false} style={{minWidth: 420}}>
                <form onSubmit={submitNewRun}>
                    <DialogBody>
                        <FormGroup label="Name" labelFor="new-run-name">
                            <InputGroup id="new-run-name" name="name" required autoFocus
                                        placeholder="static fire #1"
                                        value={runName}
                                        onChange={(e) => setRunName(e.target.value)}/>
                        </FormGroup>
                        <FormGroup label="System" labelFor="new-run-system"
                                   helperText="Optional. Immutable after creation.">
                            <HTMLSelect id="new-run-system" fill value={runSystemId}
                                        onChange={(e) => setRunSystemId(e.target.value)}>
                                <option value="">No system</option>
                                {(systemsState.data?.systems ?? []).map((system) => (
                                    <option key={system.id} value={system.id}>{system.name}</option>
                                ))}
                            </HTMLSelect>
                        </FormGroup>
                        {createError && (
                            <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                                {createError}
                            </Callout>
                        )}
                    </DialogBody>
                    <DialogFooter
                        actions={
                            <>
                                <Button text="Cancel" onClick={() => setNewRunOpen(false)}/>
                                <Button intent="primary" type="submit" text="Create"
                                        loading={submitting}/>
                            </>
                        }
                    />
                </form>
            </Dialog>
        </>
    );
}

export default Home;
