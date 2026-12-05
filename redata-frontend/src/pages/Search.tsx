import { useState } from 'react';
import { Alert, Anchor, Container, Loader, Stack, Text, TextInput, Title } from '@mantine/core';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { useQuery } from 'urql';
import { Link, useSearchParams } from 'react-router';
import Nav from '../components/Nav';
import { runsQuery } from '../api/operations';

// The server caps run lists at 500; filtering is client-side until
// server-side search lands (a later roadmap-adjacent item).
const SEARCH_LIMIT = 500;

function Search() {
    const [searchParams] = useSearchParams();
    const [q, setQ] = useState(searchParams.get('q') ?? '');
    const [state] = useQuery({ query: runsQuery, variables: { limit: SEARCH_LIMIT } });

    const query = q.trim().toLowerCase();
    const all = state.data?.runs ?? [];
    const results = query
        ? all.filter((run) => run.name.toLowerCase().includes(query))
        : all;

    return (
        <Container size="md">
            <Nav/>
            <Title order={2} mb="md">Search</Title>
            <TextInput
                placeholder="What data are you looking for?"
                leftSection={<MagnifyingGlass size={16}/>}
                value={q}
                onChange={(event) => setQ(event.currentTarget.value)}
                mb="md"
            />

            {state.fetching && <Loader />}
            {state.error && <Alert color="red">{state.error.message}</Alert>}

            {!state.fetching && !state.error && (
                <>
                    <Text c="dimmed" mb="sm">
                        {results.length} of {all.length} runs
                        {query ? ` matching "${q.trim()}"` : ''}
                        {all.length >= SEARCH_LIMIT ? ` (most recent ${SEARCH_LIMIT})` : ''}
                    </Text>
                    {results.length === 0 ? (
                        <Text c="dimmed">No matching runs.</Text>
                    ) : (
                        <Stack gap={6}>
                            {results.map((run) => (
                                <Anchor key={run.id} component={Link} to={`/run/${run.id}`} underline="hover">
                                    {run.name}
                                    <Text span c="dimmed" ml="sm">
                                        {new Date(run.createdAt).toLocaleDateString()}
                                    </Text>
                                </Anchor>
                            ))}
                        </Stack>
                    )}
                </>
            )}
        </Container>
    );
}

export default Search;
