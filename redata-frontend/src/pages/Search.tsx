import {useState} from 'react';
import {MagnifyingGlassIcon, WarningOctagonIcon} from '@phosphor-icons/react';
import {useQuery} from 'urql';
import {Link, useSearchParams} from 'react-router';
import Nav from '../components/Nav';
import {runsQuery} from '../api/operations';
import {InputGroup, InputGroupAddon, InputGroupInput} from '@/components/ui/input-group';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {
    Empty,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from '@/components/ui/empty';
import {Spinner} from '@/components/ui/spinner';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';

// The server caps run lists at 500; filtering is client-side until
// server-side search lands (a later roadmap-adjacent item).
const SEARCH_LIMIT = 500;

function Search() {
    const [searchParams] = useSearchParams();
    const [q, setQ] = useState(searchParams.get('q') ?? '');
    const [state] = useQuery({query: runsQuery, variables: {limit: SEARCH_LIMIT}});

    const query = q.trim().toLowerCase();
    const all = state.data?.runs ?? [];
    const results = query
        ? all.filter((run) => run.name.toLowerCase().includes(query))
        : all;

    return (
        <>
            <Nav/>
            <main className="mx-auto w-full max-w-[1020px] px-4 pt-6 pb-12">
                <h1 className="text-2xl font-semibold tracking-tight">Search</h1>
                <InputGroup className="mt-3 mb-3 max-w-120">
                    <InputGroupAddon>
                        <MagnifyingGlassIcon aria-hidden="true"/>
                    </InputGroupAddon>
                    <InputGroupInput
                        type="search"
                        placeholder="Filter runs by name…"
                        aria-label="Filter runs by name"
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                    />
                </InputGroup>

                {state.fetching && <Spinner/>}
                {state.error && (
                    <Alert variant="destructive">
                        <WarningOctagonIcon aria-hidden="true"/>
                        <AlertDescription>{state.error.message}</AlertDescription>
                    </Alert>
                )}

                {!state.fetching && !state.error && (
                    <>
                        <p className="my-2 text-muted-foreground">
                            {results.length} of {all.length} runs
                            {query ? ` matching "${q.trim()}"` : ''}
                            {all.length >= SEARCH_LIMIT ? ` (most recent ${SEARCH_LIMIT})` : ''}
                        </p>
                        {results.length === 0 ? (
                            <Empty>
                                <EmptyHeader>
                                    <EmptyMedia variant="icon">
                                        <MagnifyingGlassIcon aria-hidden="true"/>
                                    </EmptyMedia>
                                    <EmptyTitle>No matching runs</EmptyTitle>
                                    <EmptyDescription>Try a different name filter.</EmptyDescription>
                                </EmptyHeader>
                            </Empty>
                        ) : (
                            <Table containerProps={{role: 'region', 'aria-label': 'Search results', tabIndex: 0}}>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead scope="col">Name</TableHead>
                                        <TableHead scope="col">System</TableHead>
                                        <TableHead scope="col">Created</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {results.map((run) => (
                                        <TableRow key={run.id}>
                                            <TableCell>
                                                <Link to={`/run/${run.id}`}
                                                      className="text-link hover:underline">
                                                    {run.name}
                                                </Link>
                                            </TableCell>
                                            <TableCell>{run.system?.name ?? '—'}</TableCell>
                                            <TableCell>{new Date(run.createdAt).toLocaleDateString()}</TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </>
                )}
            </main>
        </>
    );
}

export default Search;
