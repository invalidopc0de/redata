import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeftIcon,
  PlusIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import { useMutation, useQuery } from 'urql';
import { useSearchParams } from 'react-router';
import Nav from '../components/Nav';
import { useInertBackground } from '../a11y/useInertBackground';
import { DiscoveryPane } from '../components/browser/DiscoveryPane';
import { RunDetailPane } from '../components/browser/RunDetailPane';
import {
  createRunDocument,
  groupsQuery,
  METADATA_FETCH_LIMIT,
  metadataRunsQuery,
  systemsQuery,
} from '../api/operations';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import {
  parseBrowserState,
  rangeFrom,
  serializeBrowserState,
  toggleProp,
  type BrowserState,
} from '@/lib/browserState';
import { matchesFilters, type MatchableRun, type PropPair } from '@/lib/runMatch';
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
 * (search, saved views, date ranges, filters, facets, the group tree).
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
  const truncated = fetchedRuns.length >= METADATA_FETCH_LIMIT;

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
    setSearchParams(params, { replace: true });
  };
  // Clearing the active chip drops its filters (the selection rides along —
  // it is not part of a view).
  const clearView = () =>
    update({ q: '', range: 'all', props: [], group: '', system: '', view: '' });
  const saveViewWithName = (name: string) => update({ view: name });
  const togglePropFilter = (prop: PropPair) =>
    update({ props: toggleProp(state.props, prop) });

  // --- New Run (the create affordance rides with the browser) -----------
  const [newRunOpen, setNewRunOpen] = useState(false);
  useInertBackground(newRunOpen);
  const [runName, setRunName] = useState('');
  const [runSystemId, setRunSystemId] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [, createRun] = useMutation(createRunDocument);

  // Native constraint validation gates submission (required name): the
  // browser blocks the submit, shows its bubble, and focuses the first
  // invalid field — so the button stays enabled.
  const submitNewRun = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreateError(null);
    setSubmitting(true);
    const result = await createRun({
      input: { name: runName.trim(), systemId: runSystemId || undefined },
    });
    setSubmitting(false);
    if (result.error) {
      setCreateError(result.error.message);
      return;
    }
    setNewRunOpen(false);
    setRunName('');
    setRunSystemId('');
    void refetchMetadata();
  };

  // Narrow screens (D4): the list and the details never share the screen —
  // a selection opens the details full-width with a back control.
  const showDetail = !narrow || Boolean(state.run);
  const showList = !narrow || !state.run;

  const backToList = () => update({ run: '' });

  return (
    <div className="flex h-dvh flex-col">
      <Nav />
      <header className="flex shrink-0 items-center justify-between gap-4 border-b px-4 py-2">
        <h1 className="text-sm font-semibold tracking-tight">Runs</h1>
        <Button size="sm" onClick={() => setNewRunOpen(true)}>
          <PlusIcon aria-hidden="true" data-icon="inline-start" />
          New Run
        </Button>
      </header>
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
            fetchedRuns={fetchedRuns}
            filtering={filtering}
            selectedGroup={state.group}
            selectedSystem={state.system}
            onSelectGroup={selectGroup}
            onSelectSystem={selectSystem}
            fromIso={fromIso}
            now={now}
            truncated={truncated}
            fetchedCount={fetchedRuns.length}
            loading={metadataState.fetching && !metadataState.data}
            error={metadataState.error?.message}
            onApplyView={applyView}
            onClearView={clearView}
            onSaveView={saveViewWithName}
            onToggleProp={togglePropFilter}
          />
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
            allRuns={fetchedRuns}
            onApplyProp={(prop: PropPair) =>
              update({ props: [...state.props, prop] })
            }
            onRunDeleted={backToList}
          />
        </section>
      </main>

      <Dialog open={newRunOpen} onOpenChange={setNewRunOpen}>
        {/* Draft is preserved on error/dismiss; outside clicks never close
            the form; Esc still does. */}
        <DialogContent
          className="sm:max-w-md"
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle asChild>
              <h2 className="font-heading text-sm font-medium">New Run</h2>
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={submitNewRun}>
            <FieldGroup className="gap-3">
              <Field>
                <FieldLabel htmlFor="new-run-name">Name</FieldLabel>
                <Input
                  id="new-run-name"
                  name="name"
                  required
                  placeholder="static fire #1"
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-run-system">System</FieldLabel>
                <FieldDescription id="new-run-system-hint">
                  Optional. Immutable after creation.
                </FieldDescription>
                <Select
                  value={runSystemId || 'none'}
                  onValueChange={(v) => setRunSystemId(v === 'none' ? '' : v)}
                >
                  <SelectTrigger
                    id="new-run-system"
                    aria-describedby="new-run-system-hint"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="none">No system</SelectItem>
                      {systems.map((system) => (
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
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{createError}</AlertDescription>
                </Alert>
              )}
            </FieldGroup>
            <DialogFooter className="mt-3">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={submitting}>
                {submitting ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <PlusIcon aria-hidden="true" data-icon="inline-start" />
                )}
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default RunBrowser;
