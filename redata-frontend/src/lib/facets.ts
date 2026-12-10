// Cross-filtered property facets (run-browser D3): counts computed
// CLIENT-SIDE over the bounded fetched metadata set. A facet value's count
// reflects every other active filter (search, range, other properties,
// group — the server already applied the scope ones) but NOT its own key's
// selection: that is what makes "browsing become triage" work — selecting
// vehicle=V42 keeps every other vehicle's count visible, so switching
// values is one click. Pure functions; the UI just renders the result.

import { matchesQuery, type MatchableRun, type PropPair } from './runMatch';

/** One facet value with its cross-filtered count and selection state. */
export interface FacetValue {
  value: string;
  count: number;
  selected: boolean;
}

/** One property key discovered from the data, with its values. */
export interface FacetKey {
  key: string;
  values: FacetValue[];
}

/** Values shown per key before the "more" affordance (D4: cap + more). */
export const FACET_VALUE_CAP = 6;

/** The run's value for a key ('' when it does not carry the key). */
function valueFor(run: MatchableRun, key: string): string {
  const prop = run.properties.find((p) => p.name === key);
  return prop ? prop.value : '';
}

/**
 * The property keys present in the fetched set (discovered from data, D4 —
 * no schema registry to consult), each with its distinct values sorted
 * alphabetically for stable rendering.
 */
export function discoverKeys(runs: MatchableRun[]): string[] {
  const keys = new Set<string>();
  for (const run of runs) {
    for (const prop of run.properties) {
      keys.add(prop.name);
    }
  }
  return [...keys].sort();
}

/**
 * Cross-filtered facet counts. For every key, the base set is the fetched
 * runs matching the search and every OTHER key's selection; the key's own
 * selection does not narrow its own counts (that is the cross-filter
 * contract). Each value's count is how many base runs carry it. Keys are
 * returned in alphabetical order; values by count desc, then alphabetically.
 */
export function computeFacets(
  runs: MatchableRun[],
  q: string,
  props: PropPair[],
): FacetKey[] {
  const selectedBy = new Map<string, Set<string>>();
  for (const prop of props) {
    const set = selectedBy.get(prop.key);
    if (set) set.add(prop.value);
    else selectedBy.set(prop.key, new Set([prop.value]));
  }

  const result: FacetKey[] = [];
  for (const key of discoverKeys(runs)) {
    // Base: search + every other key's selection (NOT this key's).
    const base = runs.filter((run) => {
      if (!matchesQuery(run, q)) return false;
      for (const [otherKey, values] of selectedBy) {
        if (otherKey === key) continue;
        const carried = run.properties.some(
          (p) => p.name === otherKey && values.has(p.value),
        );
        if (!carried) return false;
      }
      return true;
    });

    const counts = new Map<string, number>();
    for (const run of base) {
      const value = valueFor(run, key);
      if (!value) continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const selected = selectedBy.get(key) ?? new Set<string>();
    const values = [...counts.entries()]
      .map(([value, count]) => ({
        value,
        count,
        selected: selected.has(value),
      }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    result.push({ key, values });
  }
  return result;
}

/** True when the fetched set hit the cap — the truncation the pane must
 * surface (silent truncation is forbidden, D3). */
export function isTruncated(fetchedCount: number, cap: number): boolean {
  return fetchedCount >= cap;
}
