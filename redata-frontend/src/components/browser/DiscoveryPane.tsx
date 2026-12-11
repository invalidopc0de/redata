import { useEffect, useRef, useState } from 'react';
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
import { toggleFavoriteSystem } from '@/lib/favoriteSystems';
import type { MatchableRun } from '@/lib/runMatch';
import {
  collidesWithPreset,
  deleteView,
  hidePreset,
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
import { RunTree } from './RunTree';
import { useUserState } from './useUserState';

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
  /** A search or property filter is active (the tree's filtering mode). */
  filtering: boolean;
  /** Drill-in scope (D4's group/system params). */
  selectedGroup: string;
  selectedSystem: string;
  onSelectGroup: (groupId: string) => void;
  onSelectSystem: (systemId: string) => void;
  fromIso?: string;
  /** Bumped on a run create/rename/delete; keys the tree's lazy fetches. */
  metaRev: number;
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
 * the tree (recent runs, then groups → systems → day groups → runs).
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
  filtering,
  selectedGroup,
  selectedSystem,
  onSelectGroup,
  onSelectSystem,
  fromIso,
  metaRev,
  now,
  truncated,
  fetchedCount,
  loading,
  error,
  onApplyView,
  onClearView,
  onSaveView,
}: DiscoveryPaneProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggleExpand = (key: string) =>
    setExpanded((prev) => ({ ...prev, [key]: !(prev[key] ?? false) }));

  // The search box's local mirror. The input is controlled, but its value
  // lives in the URL (state.q) and setSearchParams lands a render later —
  // at machine-typing speed a keystroke's onChange can be overwritten by
  // the still-old URL and drop characters. searchText updates synchronously
  // on every keystroke; lastPushed records what we sent to the URL.
  // The sync effect must NOT roll the box back to a lagging commit while
  // the user is typing in it: the next keystroke would append to the
  // rolled-back value and lose the character for good. While the box holds
  // focus the URL is catching up to the user, not changing under them, so
  // the effect only pulls an EXTERNAL change (a view apply, Clear all,
  // navigation) — every one of which blurs the box first.
  const [searchText, setSearchText] = useState(state.q);
  const lastPushed = useRef(state.q);
  const typingRef = useRef(false);
  useEffect(() => {
    if (typingRef.current) return;
    if (state.q !== lastPushed.current) {
      lastPushed.current = state.q;
      setSearchText(state.q);
    }
  }, [state.q]);
  const onSearchInput = (value: string) => {
    lastPushed.current = value;
    setSearchText(value);
    onChange({ q: value });
  };

  // Saved views (D6) + hidden presets + favorite systems ride the
  // per-user state bundle (auth design: "Per-user state"): the server
  // row is the truth, changes apply optimistically, and a failed write
  // rolls back to the server's bundle with its reason announced.
  const {
    bundle,
    loadError: stateLoadError,
    mutationError,
    change: changeState,
  } = useUserState();
  const savedViews = bundle.views;
  const hiddenPresets = bundle.hiddenPresets;
  const favoriteSystems = bundle.favorites;

  const [announcement, setAnnouncement] = useState('');
  // A rejected write announces (the live region needs a change: clear
  // then set so a repeated identical rejection still speaks).
  useEffect(() => {
    if (!mutationError) return;
    setAnnouncement('');
    const timer = window.setTimeout(() => setAnnouncement(mutationError), 100);
    return () => window.clearTimeout(timer);
  }, [mutationError]);

  const toggleFavorite = (systemId: string) => {
    const starring = !favoriteSystems.includes(systemId);
    changeState((cur) => ({
      ...cur,
      favorites: toggleFavoriteSystem(cur.favorites, systemId),
    }));
    // Starring opens the Favorites section, so the system appears at the
    // top at once. The section's own default stays collapsed (Recent's
    // idiom — one `?? false` toggle base everywhere); unstar to the empty
    // hides it, and the next star reopens it.
    if (starring) {
      setExpanded((prev) =>
        prev.favorites ? prev : { ...prev, favorites: true },
      );
    }
  };
  const [savingOpen, setSavingOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  // Origin-tagged so a saved view and a preset can never share a chip key
  // (and the delete button hangs off the origin, not a name lookup).
  // Hidden presets drop out of the list entirely — v1 has no restore UI.
  const allViews: (SavedView & { origin: 'preset' | 'saved' })[] = [
    ...PRESET_VIEWS.filter((v) => !hiddenPresets.includes(v.name)).map((v) => ({
      ...v,
      origin: 'preset' as const,
    })),
    ...savedViews.map((v) => ({ ...v, origin: 'saved' as const })),
  ];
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
    // A preset already owns the name: saving under it would duplicate the
    // chip (and, before the keys were origin-namespaced, its React key).
    if (collidesWithPreset(name)) {
      setSaveError('A preset view already uses that name.');
      return;
    }
    setSaveError(null);
    changeState((cur) => ({
      ...cur,
      views: saveView(cur.views, name, addressParams),
    }));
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
            value={searchText}
            onChange={(e) => onSearchInput(e.target.value)}
            onFocus={() => {
              typingRef.current = true;
            }}
            onBlur={() => {
              typingRef.current = false;
            }}
            className="h-7 pl-7 text-xs"
          />
        </div>
      </div>

      {/* 2. Saved-view chips (D6): presets + user-saved; clicking the
          active chip clears it, a drifted set shows "modified". Every
          chip carries its removal affordance: a preset's × hides it
          (persisted), a saved view's × deletes it. */}
      <div
        role="group"
        aria-label="Saved views"
        className="flex shrink-0 flex-wrap items-center gap-1 px-2 pt-2"
      >
        {allViews.map((view) => {
          const isActive = view.name === state.view;
          return (
            <span
              key={`${view.origin}:${view.name}`}
              className="inline-flex items-center"
            >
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
              {/* The removal ×: a 24px hit box (the caret's footprint —
                  the WCAG 2.2 target-size floor the axe scans enforce)
                  around the small glyph. */}
              {view.origin === 'saved' && (
                <button
                  type="button"
                  aria-label={`Delete saved view ${view.name}`}
                  title={`Delete saved view ${view.name}`}
                  onClick={() =>
                    changeState((cur) => ({
                      ...cur,
                      views: deleteView(cur.views, view.name),
                    }))
                  }
                  className="ml-0.5 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </button>
              )}
              {view.origin === 'preset' && (
                <button
                  type="button"
                  aria-label={`Hide preset ${view.name}`}
                  title={`Hide preset ${view.name}`}
                  onClick={() =>
                    changeState((cur) => ({
                      ...cur,
                      hiddenPresets: hidePreset(cur.hiddenPresets, view.name),
                    }))
                  }
                  className="ml-0.5 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground"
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
              onChange={(e) => {
                setSaveName(e.target.value);
                setSaveError(null);
              }}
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
                setSaveError(null);
              }}
            >
              Cancel
            </Button>
            {saveError && (
              <span role="alert" className="text-[11px] text-destructive">
                {saveError}
              </span>
            )}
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

      {/* Truncation: the filtered set hit the fetch cap — say so, never
          silently (an honest partial beats a quiet lie about the whole). */}
      {truncated && (
        <p className="shrink-0 px-2 pt-2 text-[11px] text-muted-foreground">
          Showing first {fetchedCount} — narrow to see more.
        </p>
      )}

      {(error ?? stateLoadError) && (
        <Alert variant="destructive" className="mx-2 mt-2 shrink-0 py-1.5 text-xs">
          <AlertDescription>
            {[error, stateLoadError].filter(Boolean).join('; ')}
          </AlertDescription>
        </Alert>
      )}

      {/* A rejected state write: the server's reason, verbatim — visible
          AND announced (the announcement idiom). */}
      {mutationError && (
        <Alert variant="destructive" className="mx-2 mt-2 shrink-0 py-1.5 text-xs">
          <AlertDescription>{mutationError}</AlertDescription>
        </Alert>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {loading && (
        <div className="flex shrink-0 items-center gap-1.5 px-2 pt-2 text-[11px] text-muted-foreground">
          <Spinner className="size-3" aria-hidden="true" />
          Loading runs…
        </div>
      )}

      {/* 5. The tree (scrollable): recent runs, then groups → systems →
          day groups → runs. */}
      <RunTree
        roots={roots}
        ungrouped={ungrouped}
        runsBySystem={runsBySystem}
        recent={recent}
        favoriteSystems={favoriteSystems}
        onToggleFavorite={toggleFavorite}
        filtering={filtering}
        selectedGroup={selectedGroup}
        selectedSystem={selectedSystem}
        onSelectGroup={onSelectGroup}
        onSelectSystem={onSelectSystem}
        fromIso={fromIso}
        metaRev={metaRev}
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
