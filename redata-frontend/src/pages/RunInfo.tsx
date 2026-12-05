import {useState, type FormEvent} from 'react';
import {
    Button,
    Callout,
    Dialog,
    DialogBody,
    DialogFooter,
    FormGroup,
    H1,
    H2,
    HTMLTable,
    InputGroup,
    NonIdealState,
    Spinner,
    Text,
} from '@blueprintjs/core';
import {IconNames} from '@blueprintjs/icons';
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
            <main className="page-main">
                <Link to="/" className="back-link">← All runs</Link>

                {runState.fetching && <Spinner/>}
                {runState.error && (
                    <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                        {runState.error.message}
                    </Callout>
                )}

                {!runState.fetching && !runState.error && !run && (
                    <NonIdealState icon={IconNames.SEARCH} title="Run not found"
                                   description="This run does not exist (or was deleted)."
                                   action={<Button text="All runs" onClick={() => navigate('/')}/>}
                    />
                )}

                {!runState.fetching && !runState.error && run && (
                    <>
                        <div className="run-header">
                            <div>
                                <H1>{run.name}</H1>
                                <p className="dim">
                                    {run.system ? `System: ${run.system.name}` : 'No system'}
                                    {' · '}Created {new Date(run.createdAt).toLocaleString()}
                                    {' · '}Updated {new Date(run.updatedAt).toLocaleString()}
                                </p>
                            </div>
                            <div className="run-actions">
                                <Button icon={IconNames.EDIT} text="Rename"
                                        onClick={() => {
                                            setRenameValue(run.name);
                                            setDialogError(null);
                                            setRenameOpen(true);
                                        }}
                                />
                                <Button intent="danger" icon={IconNames.TRASH} text="Delete run"
                                        onClick={() => {
                                            setDialogError(null);
                                            setDeleteOpen(true);
                                        }}
                                />
                            </div>
                        </div>

                        {actionError && (
                            <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                                {actionError}
                            </Callout>
                        )}

                        <H2>Properties</H2>
                        {run.properties.length === 0 ? (
                            <p className="dim">No properties yet.</p>
                        ) : (
                            <div role="region" aria-label="Run properties" tabIndex={0} className="table-scroll">
                                <HTMLTable compact striped>
                                    <thead>
                                    <tr>
                                        <th>Name</th>
                                        <th>Value</th>
                                        <th>Actions</th>
                                    </tr>
                                    </thead>
                                    <tbody>
                                    {run.properties.map((property) => (
                                        <tr key={property.id}>
                                            <td>{property.name}</td>
                                            <td>{property.value}</td>
                                            <td>
                                                <div className="row-actions">
                                                    <Button minimal small icon={IconNames.EDIT}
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
                                                    />
                                                    <Button minimal small intent="danger" icon={IconNames.TRASH}
                                                            aria-label={`Delete property ${property.name}`}
                                                            onClick={() => removeProperty(property.id)}
                                                    />
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                    </tbody>
                                </HTMLTable>
                            </div>
                        )}

                        <form className="prop-form" onSubmit={submitAddProperty}>
                            <Text><strong>Set a property</strong></Text>{' '}
                            <Text className="dim">Setting an existing name updates its value.</Text>
                            <div className="prop-form-row">
                                <FormGroup label="Name" labelFor="prop-name">
                                    <InputGroup id="prop-name" name="prop-name" required
                                                value={propName}
                                                onChange={(e) => setPropName(e.target.value)}
                                    />
                                </FormGroup>
                                <FormGroup label="Value" labelFor="prop-value">
                                    <InputGroup id="prop-value" name="prop-value"
                                                value={propValue}
                                                onChange={(e) => setPropValue(e.target.value)}
                                    />
                                </FormGroup>
                                <Button intent="primary" type="submit" icon={IconNames.PLUS} text="Set"
                                        loading={submitting}
                                />
                            </div>
                        </form>
                    </>
                )}
            </main>

            <Dialog isOpen={renameOpen} onClose={() => setRenameOpen(false)}
                    title="Rename run" titleTagName="h1" canOutsideClickClose={false}
                    style={{minWidth: 420}}>
                <form onSubmit={submitRename}>
                    <DialogBody>
                        {dialogError && (
                            <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                                {dialogError}
                            </Callout>
                        )}
                        <FormGroup label="Name" labelFor="rename-run-name">
                            <InputGroup id="rename-run-name" name="name" required autoFocus
                                        value={renameValue}
                                        onChange={(e) => setRenameValue(e.target.value)}
                            />
                        </FormGroup>
                    </DialogBody>
                    <DialogFooter
                        actions={
                            <>
                                <Button text="Cancel" onClick={() => setRenameOpen(false)}/>
                                <Button intent="primary" type="submit" text="Save"
                                        loading={submitting}/>
                            </>
                        }
                    />
                </form>
            </Dialog>

            {/* Destructive confirmation: alertdialog semantics, focus starts on
                the safe action (Cancel), Delete stays put (Modern Web Guidance). */}
            <Dialog isOpen={deleteOpen} onClose={() => setDeleteOpen(false)}
                    title="Delete run" titleTagName="h1" role="alertdialog"
                    icon={IconNames.TRASH} style={{minWidth: 420}}>
                <DialogBody>
                    <p>
                        Delete run <strong>{run?.name}</strong> and all of its properties?
                        This cannot be undone.
                    </p>
                    {dialogError && (
                        <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                            {dialogError}
                        </Callout>
                    )}
                </DialogBody>
                <DialogFooter
                    actions={
                        <>
                            <Button text="Cancel" autoFocus
                                    onClick={() => setDeleteOpen(false)}/>
                            <Button intent="danger" text="Delete" onClick={submitDeleteRun}
                                    loading={submitting}/>
                        </>
                    }
                />
            </Dialog>

            <Dialog isOpen={editing !== null} onClose={() => setEditing(null)}
                    title={editing ? `Edit property: ${editing.name}` : ''} titleTagName="h1"
                    canOutsideClickClose={false} style={{minWidth: 420}}>
                <form onSubmit={submitEditProperty}>
                    <DialogBody>
                        {dialogError && (
                            <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                                {dialogError}
                            </Callout>
                        )}
                        <FormGroup label="Value" labelFor="edit-property-value">
                            <InputGroup id="edit-property-value" autoFocus
                                        value={editValue}
                                        onChange={(e) => setEditValue(e.target.value)}
                            />
                        </FormGroup>
                    </DialogBody>
                    <DialogFooter
                        actions={
                            <>
                                <Button text="Cancel" onClick={() => setEditing(null)}/>
                                <Button intent="primary" type="submit" text="Save"
                                        loading={submitting}/>
                            </>
                        }
                    />
                </form>
            </Dialog>
        </>
    );
}

export default RunInfo;
