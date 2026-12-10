import { useState } from 'react';
import { MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import {
  DATE_RANGES,
  type BrowserState,
  type DateRange,
} from '@/lib/browserState';
import type { MatchableRun } from '@/lib/runMatch';
import {
  type GroupNode,
  type SystemNode,
} from '@/lib/treeModel';
import { cn } from '@/lib/utils';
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
  /** A search or property filter is active (the tree's filtering mode). */
  filtering: boolean;
  fromIso?: string;
  toIso?: string;
  now: Date;
  /** The bounded fetch hit its cap — the truncation is surfaced, never
   * silent (D3/US-runb.find). */
  truncated: boolean;
  fetchedCount: number;
  loading: boolean;
  error?: string;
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
 * groups → runs). Saved views and property facets land with the facets +
 * saved-views slice; the shell and its ordering are this component.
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
  fromIso,
  toIso,
  now,
  truncated,
  fetchedCount,
  loading,
  error,
}: DiscoveryPaneProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggleExpand = (key: string) =>
    setExpanded((prev) => ({ ...prev, [key]: !(prev[key] ?? false) }));

  const filtersActive =
    state.range !== 'all' ||
    state.props.length > 0 ||
    Boolean(state.group) ||
    Boolean(state.system);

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
