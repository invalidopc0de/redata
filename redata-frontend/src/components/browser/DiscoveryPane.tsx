import { useState } from 'react';
import { MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import {
  DATE_RANGES,
  hasActiveFilters,
  type BrowserState,
  type DateRange,
} from '@/lib/browserState';
import type { MatchableRun, PropPair } from '@/lib/runMatch';
import {
  deleteView,
  loadSavedViews,
  paramsMatchView,
  PRESET_VIEWS,
  saveView,
  type SavedView,
} from '@/lib/savedViews';
import {
  type GroupNode,
  type SystemNode,
} from '@/lib/treeModel';
import { cn } from '@/lib/utils';
import { PropertyFacets } from './PropertyFacets';
import { RunTree } from './RunTree';

interface DiscoveryPaneProps {
  state: BrowserState;
  /** Filter tweaks replaceState (the page decides push vs replace). */
  onChange: (patch: Partial<BrowserState>) => void;
  /** Run selection — the page pushes the history entry. */
  onSelectRun: (runId: string) => void;
  onClearAll: () => void;
  /** Group names for the filter chips (id → name). */
  groupName: (groupId: string) => string;
  systemName: (systemId: string) => string;
  roots: GroupNode[];
  ungrouped: SystemNode[];
  runsBySystem: Map<string, MatchableRun[]>;
  recent: MatchableRun[];
  /** The bounded fetched set — the facet counts compute over it (D3). */
  fetchedRuns: MatchableRun[];
  /** A search or property filter is active (the tree's filtering mode). */
  filtering: boolean;
  /** Drill-in scope (D4's group/system params). */
  selectedGroup: string;
  selectedSystem: string;
  onSelectGroup: (groupId: string) => void;
  onSelectSystem: (systemId: string) => void;
  fromIso?: string;
  toIso?: string;
  now: Date;
  /** The bounded fetch hit its cap — the truncation is surfaced, never
   * silent (D3/US-runb.find). */
  truncated: boolean;
  fetchedCount: number;
  loading: boolean;
  error?: string;
  /** Saved views (D6): apply / clear / save-under-a-name. */
  onApplyView: (view: SavedView) => void;
  onClearView: () => void;
  onSaveView: (name: string) => void;
  /** Toggle one property facet value (the page folds it into the URL). */
  onToggleProp: (prop: PropPair) => void;
}

/** One removable chip in the active-filter bar. */
function FilterChip({
  label,
  onRemove,
}: {
  label: string;
  onRemove: () => void;
}) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-[11px]">
      <span className="max-w-40 truncate font-mono">{label}</span>
      <button
        type="button"
        aria-label={`Remove filter ${label}`}
        onClick={onRemove}
        className="grid size-4 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground"
      >
        <XIcon aria-hidden="true" className="size-3" />
      </button>
    </span>
  );
}

/**
 * The discovery pane (run-browser D4, the approved search-first ordering):
 * search → saved-view chips → date quick-ranges → active-filter bar →
 * property facets → the tree (recent runs, then groups → systems → day
 * groups → runs).
 */
export function DiscoveryPane({
  state,
  onChange,
  onSelectRun,
  onClearAll,
  groupName,
  systemName,
  roots,
  ungrouped,
  runsBySystem,
  recent,
  fetchedRuns,
  filtering,
  selectedGroup,
  selectedSystem,
  onSelectGroup,
  onSelectSystem,
  fromIso,
  toIso,
  now,
  truncated,
  fetchedCount,
  loading,
  error,
  onApplyView,
  onClearView,
  onSaveView,
  onToggleProp,
}: DiscoveryPaneProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggleExpand = (key: string) =>
    setExpanded((prev) => ({ ...prev, [key]: !(prev[key] ?? false) }));

  // Saved views (D6): user-saved live in localStorage; presets render
  // alongside. The active chip is the one whose name is in the URL and
  // whose params still match (a drifted set shows "modified").
  const [savedViews, setSavedViews] = useState<SavedView[]>(() =>
    loadSavedViews(),
  );
  const [savingOpen, setSavingOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const allViews = [...PRESET_VIEWS, ...savedViews];
  const activeView = allViews.find((v) => v.name === state.view) ?? null;
  // Rebuild the address's filter params (sans the view name) for the
  // active/modified check.
  const addressParams = new URLSearchParams();
  if (state.q) addressParams.set('q', state.q);
  if (state.range !== 'all') addressParams.set('range', state.range);
  for (const prop of state.props) {
    addressParams.append('prop', `${prop.key}=${prop.value}`);
  }
  if (state.group) addressParams.set('group', state.group);
  if (state.system) addressParams.set('system', state.system);
  const viewModified =
    activeView !== null && !paramsMatchView(addressParams, activeView);

  const submitSaveView = () => {
    const name = saveName.trim();
    if (!name) return;
    setSavedViews(saveView(name, addressParams));
    onSaveView(name);
    setSavingOpen(false);
    setSaveName('');
  };

  const filtersActive = hasActiveFilters(state);
  const setRange = (range: DateRange) => onChange({ range });

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 1. Search: run names, system names, property values — live. */}
      <div className="shrink-0 px-2 pt-2">
        <div className="relative">
          <MagnifyingGlassIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search runs, systems, and properties"
            placeholder="Search runs, systems, properties…"
            value={state.q}
            onChange={(e) => onChange({ q: e.target.value })}
            className="h-7 pl-7 text-xs"
          />
        </div>
      </div>

      {/* 2. Saved-view chips (D6): presets + user-saved; clicking the
          active chip clears it, a drifted set shows "modified". */}
      <div
        role="group"
        aria-label="Saved views"
        className="flex shrink-0 flex-wrap items-center gap-1 px-2 pt-2"
      >
        {allViews.map((view) => {
          const isActive = view.name === state.view;
          const isUserView = savedViews.some((v) => v.name === view.name);
          return (
            <span key={view.name} className="inline-flex items-center">
              <button
                type="button"
                aria-pressed={isActive}
                title={
                  isActive && viewModified
                    ? `${view.name} (modified)`
                    : view.name
                }
                onClick={() => (isActive ? onClearView() : onApplyView(view))}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]',
                  isActive
                    ? 'border-foreground bg-foreground text-background'
                    : 'bg-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="max-w-32 truncate">{view.name}</span>
                {isActive && viewModified && (
                  <span aria-hidden="true">•</span>
                )}
                {isActive && viewModified && (
                  <span className="sr-only">modified</span>
                )}
              </button>
              {isUserView && (
                <button
                  type="button"
                  aria-label={`Delete saved view ${view.name}`}
                  title={`Delete saved view ${view.name}`}
                  onClick={() => setSavedViews(deleteView(view.name))}
                  className="ml-0.5 grid size-4 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </button>
              )}
            </span>
          );
        })}
        {savingOpen ? (
          <span className="inline-flex items-center gap-1">
            <Input
              aria-label="View name"
              placeholder="View name"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitSaveView();
              }}
              className="h-6 w-32 text-[11px]"
            />
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={submitSaveView}
            >
              Save
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1 text-[11px]"
              onClick={() => {
                setSavingOpen(false);
                setSaveName('');
              }}
            >
              Cancel
            </Button>
          </span>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[11px]"
            disabled={!filtersActive && !state.view}
            onClick={() => setSavingOpen(true)}
          >
            Save view
          </Button>
        )}
      </div>

      {/* 3. Date quick-ranges (segmented; the mockup's all/7d/30d). */}
      <div
        role="group"
        aria-label="Date range"
        className="flex shrink-0 gap-1 px-2 pt-2"
      >
        {DATE_RANGES.map((range) => (
          <button
            key={range.value}
            type="button"
            aria-pressed={state.range === range.value}
            onClick={() => setRange(range.value)}
            className={cn(
              'rounded-full border px-2.5 py-0.5 text-[11px]',
              state.range === range.value
                ? 'border-foreground bg-foreground text-background'
                : 'bg-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {range.label}
          </button>
        ))}
      </div>

      {/* 4. Active-filter bar: removable chips + Clear all; hidden when
          empty (the absence is itself feedback that nothing is filtered). */}
      {filtersActive && (
        <div
          role="group"
          aria-label="Active filters"
          className="flex shrink-0 flex-wrap items-center gap-1 px-2 pt-2"
        >
          {state.range !== 'all' && (
            <FilterChip
              label={`created ${state.range === '7d' ? 'last 7 days' : 'last 30 days'}`}
              onRemove={() => onChange({ range: 'all' })}
            />
          )}
          {state.group && (
            <FilterChip
              label={`group: ${groupName(state.group)}`}
              onRemove={() => onChange({ group: '' })}
            />
          )}
          {state.system && (
            <FilterChip
              label={`system: ${systemName(state.system)}`}
              onRemove={() => onChange({ system: '' })}
            />
          )}
          {state.props.map((prop) => (
            <FilterChip
              key={`${prop.key}=${prop.value}`}
              label={`${prop.key}=${prop.value}`}
              onRemove={() =>
                onChange({
                  props: state.props.filter(
                    (p) => !(p.key === prop.key && p.value === prop.value),
                  ),
                })
              }
            />
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-[11px]"
            onClick={onClearAll}
          >
            Clear all
          </Button>
        </div>
      )}

      {/* 5. Property facets: keys discovered from the data, values with
          cross-filtered counts (D3). Hidden when the set carries none. */}
      <PropertyFacets
        runs={fetchedRuns}
        q={state.q}
        props={state.props}
        onToggleProp={onToggleProp}
      />

      {/* Truncation: the filtered set hit the fetch cap — say so, never
          silently (a facet count lying about the whole is worse than an
          honest partial). */}
      {truncated && (
        <p className="shrink-0 px-2 pt-2 text-[11px] text-muted-foreground">
          Showing first {fetchedCount} — narrow to see more.
        </p>
      )}

      {error && (
        <Alert variant="destructive" className="mx-2 mt-2 shrink-0 py-1.5 text-xs">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {loading && (
        <div className="flex shrink-0 items-center gap-1.5 px-2 pt-2 text-[11px] text-muted-foreground">
          <Spinner className="size-3" aria-hidden="true" />
          Loading runs…
        </div>
      )}

      {/* 6. The tree (scrollable): recent runs, then groups → systems →
          day groups → runs. */}
      <RunTree
        roots={roots}
        ungrouped={ungrouped}
        runsBySystem={runsBySystem}
        recent={recent}
        filtering={filtering}
        selectedGroup={selectedGroup}
        selectedSystem={selectedSystem}
        onSelectGroup={onSelectGroup}
        onSelectSystem={onSelectSystem}
        fromIso={fromIso}
        toIso={toIso}
        now={now}
        selectedRunId={state.run}
        onSelectRun={onSelectRun}
        expanded={expanded}
        onToggleExpand={toggleExpand}
        onClearFilters={onClearAll}
      />
    </div>
  );
}
