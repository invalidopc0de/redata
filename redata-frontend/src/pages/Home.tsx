import { useState } from 'react';
import {
    Alert,
    Anchor,
    Button,
    Container,
    Group,
    Loader,
    Modal,
    Select,
    Stack,
    Table,
    Text,
    TextInput,
    Title,
} from '@mantine/core';
import { useMutation, useQuery } from 'urql';
import { Link } from 'react-router';
import { Plus } from '@phosphor-icons/react';
import Nav from '../components/Nav';
import { createRunDocument, runsQuery, systemsQuery } from '../api/operations';

function Home() {
    const [runsState, refetchRuns] = useQuery({ query: runsQuery });
    const [systemsState] = useQuery({ query: systemsQuery });

    const [newRunOpen, setNewRunOpen] = useState(false);
    const [runName, setRunName] = useState('');
    const [runSystemId, setRunSystemId] = useState<string | null>(null);
    const [createError, setCreateError] = useState<string | null>(null);
    const [, createRun] = useMutation(createRunDocument);

    const submitNewRun = async () => {
        setCreateError(null);
        const result = await createRun({
            input: { name: runName.trim(), systemId: runSystemId ?? undefined },
        });
        if (result.error) {
            setCreateError(result.error.message);
            return;
        }
        setNewRunOpen(false);
        setRunName('');
        setRunSystemId(null);
        refetchRuns();
    };

    const runs = runsState.data?.runs ?? [];

    return (
        <Container size="md">
            <Nav/>
            <Group justify="space-between" mb="md">
                <Title order={2}>Runs</Title>
                <Button leftSection={<Plus size={16}/>} onClick={() => setNewRunOpen(true)}>
                    New Run
                </Button>
            </Group>

            {runsState.fetching && <Loader />}
            {runsState.error && <Alert color="red">{runsState.error.message}</Alert>}

            {!runsState.fetching && !runsState.error && (
                <>
                    {runs.length === 0 ? (
                        <Text c="dimmed">No runs yet — create the first one.</Text>
                    ) : (
                        <Table striped highlightOnHover withTableBorder>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>Name</Table.Th>
                                    <Table.Th>System</Table.Th>
                                    <Table.Th>Created</Table.Th>
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {runs.map((run) => (
                                    <Table.Tr key={run.id}>
                                        <Table.Td>
                                            <Anchor component={Link} to={`/run/${run.id}`}>
                                                {run.name}
                                            </Anchor>
                                        </Table.Td>
                                        <Table.Td>{run.system?.name ?? '—'}</Table.Td>
                                        <Table.Td>{new Date(run.createdAt).toLocaleString()}</Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    )}
                </>
            )}

            <Modal opened={newRunOpen} onClose={() => setNewRunOpen(false)} title="New Run">
                <Stack>
                    <TextInput
                        label="Name"
                        placeholder="static fire #1"
                        value={runName}
                        onChange={(event) => setRunName(event.currentTarget.value)}
                        autoFocus
                    />
                    <Select
                        label="System (optional)"
                        placeholder="No system"
                        clearable
                        data={(systemsState.data?.systems ?? []).map((system) => ({
                            value: system.id,
                            label: system.name,
                        }))}
                        value={runSystemId}
                        onChange={setRunSystemId}
                    />
                    {createError && <Alert color="red">{createError}</Alert>}
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setNewRunOpen(false)}>
                            Cancel
                        </Button>
                        <Button onClick={submitNewRun} disabled={runName.trim() === ''}>
                            Create
                        </Button>
                    </Group>
                </Stack>
            </Modal>
        </Container>
    );
}

export default Home;
