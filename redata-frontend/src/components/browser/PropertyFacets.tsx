import { useMemo, useState } from 'react';
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react';
import {
  computeFacets,
  FACET_VALUE_CAP,
  type FacetKey,
} from '@/lib/facets';
import type { MatchableRun, PropPair } from '@/lib/runMatch';
import { cn } from '@/lib/utils';

interface PropertyFacetsProps {
  /** The bounded fetched set — facet counts are computed client-side over
   * it (D3), cross-filtered against the active search/selections. */
  runs: MatchableRun[];
  q: string;
  props: PropPair[];
  onToggleProp: (prop: PropPair) => void;
}

/**
 * Property facets (run-browser D3/D4): keys discovered from the data,
 * values with CROSS-FILTERED counts — a value's count reflects every
 * other active filter but not its own key's selection, so switching
 * values is one click. Each key collapses; a key with more values than
 * the cap shows a "more" affordance. Hidden entirely when the fetched
 * set carries no properties (nothing to facet).
 */
export function PropertyFacets({
  runs,
  q,
  props,
  onToggleProp,
}: PropertyFacetsProps) {
  const facets = useMemo(() => computeFacets(runs, q, props), [runs, q, props]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (facets.length === 0) return null;

  return (
    <div
      role="group"
      aria-label="Property facets"
      className="shrink-0 space-y-1 px-2 pt-2"
    >
      {facets.map((facet) => (
        <FacetKeySection
          key={facet.key}
          facet={facet}
          collapsed={collapsed[facet.key] ?? false}
          expanded={expanded[facet.key] ?? false}
          onToggleCollapse={() =>
            setCollapsed((prev) => ({ ...prev, [facet.key]: !prev[facet.key] }))
          }
          onExpandMore={() =>
            setExpanded((prev) => ({ ...prev, [facet.key]: true }))
          }
          onToggleProp={onToggleProp}
        />
      ))}
    </div>
  );
}

function FacetKeySection({
  facet,
  collapsed,
  expanded,
  onToggleCollapse,
  onExpandMore,
  onToggleProp,
}: {
  facet: FacetKey;
  collapsed: boolean;
  expanded: boolean;
  onToggleCollapse: () => void;
  onExpandMore: () => void;
  onToggleProp: (prop: PropPair) => void;
}) {
  const shown = expanded
    ? facet.values
    : facet.values.slice(0, FACET_VALUE_CAP);
  const hidden = facet.values.length - shown.length;
  const selectedCount = facet.values.filter((v) => v.selected).length;

  return (
    <div>
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={onToggleCollapse}
        className="flex min-h-6 w-full items-center gap-1 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase hover:text-foreground"
      >
        {collapsed ? (
          <CaretRightIcon aria-hidden="true" className="size-3" />
        ) : (
          <CaretDownIcon aria-hidden="true" className="size-3" />
        )}
        <span className="truncate">{facet.key}</span>
        {selectedCount > 0 && (
          <span className="font-mono text-[10px]">({selectedCount})</span>
        )}
      </button>
      {!collapsed && (
        <div className="mt-1 flex flex-wrap gap-1 pl-4">
          {shown.map((value) => (
            <button
              key={value.value}
              type="button"
              aria-pressed={value.selected}
              onClick={() =>
                onToggleProp({ key: facet.key, value: value.value })
              }
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]',
                value.selected
                  ? 'border-foreground bg-foreground text-background'
                  : 'bg-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              <span className="max-w-36 truncate font-mono">{value.value}</span>
              <span className="font-mono text-[10px] tabular-nums">
                {value.count}
              </span>
            </button>
          ))}
          {hidden > 0 && (
            <button
              type="button"
              onClick={onExpandMore}
              className="rounded-full px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              +{hidden} more
            </button>
          )}
        </div>
      )}
    </div>
  );
}
