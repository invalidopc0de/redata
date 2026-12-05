import { useState } from 'react';
import {
    ActionIcon,
    Alert,
    Anchor,
    Button,
    Container,
    Group,
    Loader,
    Modal,
    Paper,
    Stack,
    Table,
    Text,
    TextInput,
    Title,
} from '@mantine/core';
import { useMutation, useQuery } from 'urql';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import Nav from '../components/Nav';
import {
    deleteRunDocument,
    deleteRunPropertyDocument,
    runQuery,
    setRunPropertyDocument,
    updateRunDocument,
    updateRunPropertyDocument,
} from '../api/operations';

function RunInfo() {
    const { runId } = useParams();
    const navigate = useNavigate();

    const [runState, refetchRun] = useQuery({ query: runQuery, variables: { id: runId ?? '' } });
    const run = runState.data?.run;

    const [actionError, setActionError] = useState<string | null>(null);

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

    const submitRename = async () => {
        if (!run) return;
        setActionError(null);
        const result = await updateRun({ input: { id: run.id, name: renameValue.trim() } });
        if (result.error) {
            setActionError(result.error.message);
            return;
        }
        setRenameOpen(false);
        refetchRun();
    };

    const submitDeleteRun = async () => {
        if (!run) return;
        setActionError(null);
        const result = await deleteRun({ id: run.id });
        if (result.error) {
            setActionError(result.error.message);
            return;
        }
        navigate('/');
    };

    const submitAddProperty = async () => {
        if (!run) return;
        setActionError(null);
        const result = await setProperty({
            input: { runId: run.id, name: propName.trim(), value: propValue },
        });
        if (result.error) {
            setActionError(result.error.message);
            return;
        }
        setPropName('');
        setPropValue('');
        refetchRun();
    };

    const submitEditProperty = async () => {
        if (!editing) return;
        setActionError(null);
        const result = await updateProperty({ input: { id: editing.id, value: editValue } });
        if (result.error) {
            setActionError(result.error.message);
            return;
        }
        setEditing(null);
        refetchRun();
    };

    const removeProperty = async (id: string) => {
        setActionError(null);
        const result = await deleteProperty({ id });
        if (result.error) {
            setActionError(result.error.message);
            return;
        }
        refetchRun();
    };

    return (
        <Container size="md">
            <Nav/>
            <Anchor component={Link} to="/" underline="hover" mb="md">
                <Group gap={6} wrap="nowrap">
                    <ArrowLeft size={14}/>
                    <Text size="sm">All runs</Text>
                </Group>
            </Anchor>

            {runState.fetching && <Loader />}
            {runState.error && <Alert color="red">{runState.error.message}</Alert>}

            {!runState.fetching && !runState.error && !run && (
                <Alert color="yellow">Run not found.</Alert>
            )}

            {!runState.fetching && !runState.error && run && (
                <>
                    <Group justify="space-between" align="flex-start" mb="md">
                        <Stack gap={4}>
                            <Title order={2}>{run.name}</Title>
                            <Text c="dimmed" size="sm">
                                {run.system ? `System: ${run.system.name}` : 'No system'}
                            </Text>
                            <Text c="dimmed" size="sm">
                                Created {new Date(run.createdAt).toLocaleString()} ·
                                Updated {new Date(run.updatedAt).toLocaleString()}
                            </Text>
                        </Stack>
                        <Group>
                            <Button
                                variant="default"
                                onClick={() => {
                                    setRenameValue(run.name);
                                    setRenameOpen(true);
                                }}
                            >
                                Rename
                            </Button>
                            <Button color="red" variant="outline" onClick={() => setDeleteOpen(true)}>
                                Delete run
                            </Button>
                        </Group>
                    </Group>

                    {actionError && (
                        <Alert color="red" mb="md" onClose={() => setActionError(null)}>
                            {actionError}
                        </Alert>
                    )}

                    <Title order={4} mb="sm">Properties</Title>
                    {run.properties.length === 0 ? (
                        <Text c="dimmed" mb="md">No properties yet.</Text>
                    ) : (
                        <Table striped highlightOnHover withTableBorder mb="md">
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>Name</Table.Th>
                                    <Table.Th>Value</Table.Th>
                                    <Table.Th m={0}/>
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {run.properties.map((property) => (
                                    <Table.Tr key={property.id}>
                                        <Table.Td>{property.name}</Table.Td>
                                        <Table.Td>{property.value}</Table.Td>
                                        <Table.Td m={0}>
                                            <Group gap={4} wrap="nowrap" justify="flex-end">
                                                <ActionIcon
                                                    variant="subtle"
                                                    aria-label={`Edit ${property.name}`}
                                                    onClick={() => {
                                                        setEditing({
                                                            id: property.id,
                                                            name: property.name,
                                                            value: property.value,
                                                        });
                                                        setEditValue(property.value);
                                                    }}
                                                >
                                                    <PencilSimple size={16}/>
                                                </ActionIcon>
                                                <ActionIcon
                                                    variant="subtle"
                                                    color="red"
                                                    aria-label={`Delete ${property.name}`}
                                                    onClick={() => removeProperty(property.id)}
                                                >
                                                    <Trash size={16}/>
                                                </ActionIcon>
                                            </Group>
                                        </Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    )}

                    <Paper withBorder p="md" mb="md">
                        <Text size="sm" fw={500} mb="xs">
                            Set a property
                        </Text>
                        <Text size="xs" c="dimmed" mb="sm">
                            Setting an existing name updates its value.
                        </Text>
                        <Group align="flex-end">
                            <TextInput
                                label="Name"
                                placeholder="thrust"
                                value={propName}
                                onChange={(event) => setPropName(event.currentTarget.value)}
                                style={{ flex: 1 }}
                            />
                            <TextInput
                                label="Value"
                                placeholder="12k lbf"
                                value={propValue}
                                onChange={(event) => setPropValue(event.currentTarget.value)}
                                style={{ flex: 2 }}
                            />
                            <Button
                                leftSection={<Plus size={16}/>}
                                onClick={submitAddProperty}
                                disabled={propName.trim() === ''}
                            >
                                Set
                            </Button>
                        </Group>
                    </Paper>
                </>
            )}

            <Modal opened={renameOpen} onClose={() => setRenameOpen(false)} title="Rename run">
                <Stack>
                    <TextInput
                        label="Name"
                        value={renameValue}
                        onChange={(event) => setRenameValue(event.currentTarget.value)}
                        autoFocus
                    />
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setRenameOpen(false)}>
                            Cancel
                        </Button>
                        <Button onClick={submitRename} disabled={renameValue.trim() === ''}>
                            Save
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal opened={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete run">
                <Stack>
                    <Text>
                        Delete run <Text span fw={700}>{run?.name}</Text> and all of its properties?
                        This cannot be undone.
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setDeleteOpen(false)}>
                            Cancel
                        </Button>
                        <Button color="red" onClick={submitDeleteRun}>
                            Delete
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={editing !== null}
                onClose={() => setEditing(null)}
                title={editing ? `Edit property: ${editing.name}` : ''}
            >
                <Stack>
                    <TextInput
                        label="Value"
                        value={editValue}
                        onChange={(event) => setEditValue(event.currentTarget.value)}
                        autoFocus
                    />
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setEditing(null)}>
                            Cancel
                        </Button>
                        <Button onClick={submitEditProperty}>Save</Button>
                    </Group>
                </Stack>
            </Modal>
        </Container>
    );
}

export default RunInfo;
