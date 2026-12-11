import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftIcon } from '@phosphor-icons/react';
import { useQuery } from 'urql';
import { useSearchParams } from 'react-router';
import Nav from '../components/Nav';
import { DiscoveryPane } from '../components/browser/DiscoveryPane';
import { RolesPanel } from '../components/browser/RolesPanel';
import { RunDetailPane } from '../components/browser/RunDetailPane';
import {
  groupsQuery,
  METADATA_FETCH_LIMIT,
  metadataRunsQuery,
  systemsQuery,
} from '../api/operations';
import { Button } from '@/components/ui/button';
import {
  fetchTruncated,
  parseBrowserState,
  rangeFrom,
  serializeBrowserState,
  type BrowserState,
} from '@/lib/browserState';
import { matchesFilters, type MatchableRun } from '@/lib/runMatch';
import { viewParams, type SavedView } from '@/lib/savedViews';
import {
  assembleGroups,
  countRunsBySystemIn,
  recentRuns,
  scopeForest,
  RECENT_LIMIT,
} from '@/lib/treeModel';
import { cn } from '@/lib/utils';

/** Track a media query (the narrow-screen collapse, D4). */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const handler = (event: MediaQueryListEvent) => setMatches(event.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, [query]);
  return matches;
}

/**
 * The run browser (run-browser D4): the two-pane shell that replaces the
 * flat runs list + the standalone details page. Left: the discovery pane
 * (search, saved views, date ranges, filters, the group tree).
 * Right: the selected run's details. The URL is the source of truth for
 * every piece of state (D4): filter tweaks replaceState, selection pushes,
 * so the address bar stays shareable and refresh-safe.
 */
function RunBrowser() {
  const [searchParams, setSearchParams] = useSearchParams();
  const state = parseBrowserState(searchParams);
  // The day labels (Today/Yesterday) anchor on mount-time "now"; the
  // quick-ranges' instant likewise, so a session's window is stable.
  const [now] = useState(() => new Date());
  const narrow = useMediaQuery('(max-width: 767px)');

  /** Filter tweaks replace the history entry (one per keystroke would spam
   * the stack); selection pushes (back returns to the previous selection). */
  const update = (patch: Partial<BrowserState>, push = false) => {
    const next = { ...state, ...patch };
    setSearchParams(serializeBrowserState(next), { replace: !push });
  };
  const selectRun = (runId: string) => update({ run: runId }, true);

  // Drill-in scope (D4's group/system params): selecting a group or system
  // scopes the browser to that branch; selecting the active one again is a
  // no-op (the removable chip / Clear all is the way out). Filter tweaks,
  // so replaceState.
  const selectGroup = (groupId: string) => {
    if (state.group === groupId) return;
    update({ group: groupId, system: '' });
  };
  const selectSystem = (systemId: string) => {
    if (state.system === systemId) return;
    update({ system: systemId, group: '' });
  };

  const [groupsState] = useQuery({ query: groupsQuery });
  const [systemsState] = useQuery({ query: systemsQuery });

  // The bounded metadata fetch (D3): the server applies the scope filters
  // (system, group subtree, date range); search and property selections
  // apply client-side over what came back.
  const fromIso = rangeFrom(state.range, now);
  const [metadataState, refetchMetadata] = useQuery({
    query: metadataRunsQuery,
    variables: {
      limit: METADATA_FETCH_LIMIT,
      systemId: state.system || undefined,
      groupId: state.group || undefined,
      from: fromIso,
    },
  });

  const groups = useMemo(
    () => groupsState.data?.groups ?? [],
    [groupsState.data],
  );
  const systems = useMemo(
    () => systemsState.data?.systems ?? [],
    [systemsState.data],
  );
  const fetchedRuns = useMemo<MatchableRun[]>(
    () => metadataState.data?.runs ?? [],
    [metadataState.data],
  );

  const filtering = Boolean(state.q.trim()) || state.props.length > 0;
  const filteredRuns = useMemo(
    () => fetchedRuns.filter((run) => matchesFilters(run, state.q, state.props)),
    [fetchedRuns, state.q, state.props],
  );

  const runsBySystem = useMemo(() => {
    const bySystem = new Map<string, MatchableRun[]>();
    for (const run of filteredRuns) {
      const id = run.system?.id;
      if (!id) continue;
      const list = bySystem.get(id);
      if (list) list.push(run);
      else bySystem.set(id, [run]);
    }
    return bySystem;
  }, [filteredRuns]);

  const { roots, ungrouped } = useMemo(
    () => assembleGroups(groups, systems, countRunsBySystemIn(filteredRuns)),
    [groups, systems, filteredRuns],
  );
  // Drill-in scoping (D4's group/system params): the tree shows the
  // selected branch alone.
  const scoped = useMemo(
    () => scopeForest(roots, ungrouped, state.group, state.system),
    [roots, ungrouped, state.group, state.system],
  );
  const recent = useMemo(
    () => recentRuns(filteredRuns, RECENT_LIMIT),
    [filteredRuns],
  );
  const truncated = fetchTruncated(fetchedRuns.length, METADATA_FETCH_LIMIT);

  const groupName = (groupId: string) =>
    groups.find((g) => g.groupId === groupId)?.name ?? '—';
  const systemName = (systemId: string) =>
    systems.find((s) => s.id === systemId)?.name ?? '—';

  const clearAll = () =>
    update({
      q: '',
      range: 'all',
      props: [],
      group: '',
      system: '',
      view: '',
    });

  // --- Saved views (D6): the URL is the source of truth; a view is a
  // named param set. Applying writes the view's params + its name; the
  // active chip clears; saving stores the current params under a name.
  const applyView = (view: SavedView) => {
    const params = viewParams(view);
    params.set('view', view.name);
    // The selection is not part of a view — clearView carries it across the
    // same way — so applying a view keeps the run the user has selected
    // instead of replacing the whole param set and dropping it.
    if (state.run) params.set('run', state.run);
    setSearchParams(params, { replace: true });
  };
  // Clearing the active chip drops its filters (the selection rides along —
  // it is not part of a view).
  const clearView = () =>
    update({ q: '', range: 'all', props: [], group: '', system: '', view: '' });
  const saveViewWithName = (name: string) => update({ view: name });

  // Run mutations happen in the detail pane (rename/delete) and the nav's
  // New Run action. The tree's lazy per-system fetches are separate queries
  // the page's own refetch never touches, so a mutation refreshes BOTH: the
  // bounded fetch (the tree counts and Recent) and metaRev, which keys the
  // open branches' lazy fetches so they refetch too.
  const [metaRev, setMetaRev] = useState(0);
  useEffect(() => {
    const onRunChanged = () => {
      void refetchMetadata();
      setMetaRev((rev) => rev + 1);
    };
    window.addEventListener('redata:run-created', onRunChanged);
    window.addEventListener('redata:run-changed', onRunChanged);
    return () => {
      window.removeEventListener('redata:run-created', onRunChanged);
      window.removeEventListener('redata:run-changed', onRunChanged);
    };
  }, [refetchMetadata]);

  // One alert for the pane: the metadata, groups, and systems queries all
  // feed this page, and swallowing any of their errors would hide a real
  // failure behind a healthy-looking tree.
  const loadError =
    [
      metadataState.error?.message,
      groupsState.error?.message,
      systemsState.error?.message,
    ]
      .filter(Boolean)
      .join('; ') || undefined;

  // Narrow screens (D4): the list and the details never share the screen —
  // a selection opens the details full-width with a back control.
  const showDetail = !narrow || Boolean(state.run);
  const showList = !narrow || !state.run;

  const backToList = () => update({ run: '' });

  return (
    <div className="flex h-dvh flex-col">
      <Nav />
      {/* The page name rides sr-only, the Explore idiom: the nav tab
          already carries it visibly, and a second visible title would
          duplicate it. The New Run action lives in the nav — creating a
          run is reachable from every page. */}
      <h1 className="sr-only">Runs</h1>
      <main className="flex min-h-0 flex-1">
        <aside
          className={cn(
            'min-h-0 w-full flex-col border-r md:flex md:w-80 md:shrink-0 lg:w-96',
            showList ? 'flex' : 'hidden md:flex',
          )}
          aria-label="Discovery"
        >
          <DiscoveryPane
            state={state}
            onChange={(patch) => update(patch)}
            onClearAll={clearAll}
            onSelectRun={selectRun}
            groupName={groupName}
            systemName={systemName}
            roots={scoped.roots}
            ungrouped={scoped.ungrouped}
            runsBySystem={runsBySystem}
            recent={recent}
            filtering={filtering}
            selectedGroup={state.group}
            selectedSystem={state.system}
            onSelectGroup={selectGroup}
            onSelectSystem={selectSystem}
            fromIso={fromIso}
            metaRev={metaRev}
            now={now}
            truncated={truncated}
            fetchedCount={fetchedRuns.length}
            loading={metadataState.fetching && !metadataState.data}
            error={loadError}
            onApplyView={applyView}
            onClearView={clearView}
            onSaveView={saveViewWithName}
          />
          {/* The roles panel (auth design: "Roles"): the admin-only
              role-management surface; it renders nothing for anyone
              else. */}
          <RolesPanel groups={groups} systems={systems} />
        </aside>
        <section
          className={cn(
            'min-h-0 min-w-0 flex-1 flex-col',
            showDetail ? 'flex' : 'hidden md:flex',
          )}
          aria-label="Run details"
        >
          {narrow && state.run && (
            <div className="shrink-0 border-b px-2 py-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={backToList}
                aria-label="Back to run list"
              >
                <ArrowLeftIcon aria-hidden="true" data-icon="inline-start" />
                Back
              </Button>
            </div>
          )}
          <RunDetailPane
            runId={state.run}
            systems={systems}
            groups={groups}
            onRunDeleted={backToList}
          />
        </section>
      </main>
    </div>
  );
}

export default RunBrowser;
