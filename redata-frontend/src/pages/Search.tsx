import {useState} from 'react';
import {Callout, HTMLTable, H1, InputGroup, NonIdealState, Spinner} from '@blueprintjs/core';
import {IconNames} from '@blueprintjs/icons';
import {useQuery} from 'urql';
import {Link, useSearchParams} from 'react-router';
import Nav from '../components/Nav';
import {runsQuery} from '../api/operations';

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
            <main className="page-main">
                <H1>Search</H1>
                <InputGroup
                    leftIcon={IconNames.SEARCH}
                    type="search"
                    placeholder="Filter runs by name…"
                    aria-label="Filter runs by name"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    style={{maxWidth: 480, marginBottom: '0.75rem'}}
                />

                {state.fetching && <Spinner/>}
                {state.error && (
                    <Callout intent="danger" icon={IconNames.ERROR} role="alert">
                        {state.error.message}
                    </Callout>
                )}

                {!state.fetching && !state.error && (
                    <>
                        <p className="dim">
                            {results.length} of {all.length} runs
                            {query ? ` matching "${q.trim()}"` : ''}
                            {all.length >= SEARCH_LIMIT ? ` (most recent ${SEARCH_LIMIT})` : ''}
                        </p>
                        {results.length === 0 ? (
                            <NonIdealState icon={IconNames.SEARCH} title="No matching runs"
                                           description="Try a different name filter."/>
                        ) : (
                            <div role="region" aria-label="Search results" tabIndex={0} className="table-scroll">
                                <HTMLTable compact striped interactive>
                                    <thead>
                                    <tr>
                                        <th>Name</th>
                                        <th>System</th>
                                        <th>Created</th>
                                    </tr>
                                    </thead>
                                    <tbody>
                                    {results.map((run) => (
                                        <tr key={run.id}>
                                            <td><Link to={`/run/${run.id}`}>{run.name}</Link></td>
                                            <td>{run.system?.name ?? '—'}</td>
                                            <td>{new Date(run.createdAt).toLocaleDateString()}</td>
                                        </tr>
                                    ))}
                                    </tbody>
                                </HTMLTable>
                            </div>
                        )}
                    </>
                )}
            </main>
        </>
    );
}

export default Search;
