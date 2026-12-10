// Shared run-matching predicates (run-browser D3): the search/property
// filter math over the bounded fetched metadata set. Pure and side-effect
// free so the cross-filter and association logic is unit-testable without
// mounting React. The facet-count module (facets.ts) builds on these.

/** The run fields the browser's matching reads — a metadata-query row fits
 * as-is (name, createdAt, system, properties). */
export interface MatchableRun {
  id: string;
  name: string;
  createdAt: string;
  system?: { id: string; name: string } | null;
  properties: { id: string; name: string; value: string }[];
}

/** One selected property pair (the URL's prop params). */
export interface PropPair {
  key: string;
  value: string;
}

/** Search (q) matches run names, system names, and property values —
 * case-insensitive substring (US-runb.find: "try V42"). */
export function matchesQuery(run: MatchableRun, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  if (run.name.toLowerCase().includes(needle)) return true;
  if ((run.system?.name ?? '').toLowerCase().includes(needle)) return true;
  return run.properties.some((p) =>
    p.value.toLowerCase().includes(needle),
  );
}

/** Property selections: a run matches when it carries every selected pair
 * (AND across keys). Within one key the URL carries one pair per value;
 * selecting two values of the same key ORs them (the facet's multi-select),
 * so a key matches when the run carries ANY of its selected values. */
export function matchesProps(run: MatchableRun, props: PropPair[]): boolean {
  const byKey = new Map<string, string[]>();
  for (const prop of props) {
    const values = byKey.get(prop.key);
    if (values) values.push(prop.value);
    else byKey.set(prop.key, [prop.value]);
  }
  for (const [key, values] of byKey) {
    const carried = run.properties.some(
      (p) => p.name === key && values.includes(p.value),
    );
    if (!carried) return false;
  }
  return true;
}

/** The full client-side predicate: search + property selections (the
 * server already applied the scope filters — system, group, date range). */
export function matchesFilters(
  run: MatchableRun,
  q: string,
  props: PropPair[],
): boolean {
  return matchesQuery(run, q) && matchesProps(run, props);
}

/** One shared-property association: the pair and the runs (other than the
 * selected one) carrying it — the "Found via" provenance block's rows. */
export interface Association {
  key: string;
  value: string;
  runs: MatchableRun[];
}

/** The selected run's associations: for every (key, value) pair it carries,
 * the OTHER fetched runs carrying the same pair, ordered by pair then by
 * the associated run's recency. This is association-as-discovery (D4):
 * "View them" applies the pair as a filter. */
export function associationsFor(
  selected: MatchableRun,
  all: MatchableRun[],
): Association[] {
  const byPair = new Map<string, MatchableRun[]>();
  for (const run of all) {
    if (run.id === selected.id) continue;
    for (const p of run.properties) {
      const shared = selected.properties.some(
        (sp) => sp.name === p.name && sp.value === p.value,
      );
      if (!shared) continue;
      const pairKey = `${p.name}=${p.value}`;
      const list = byPair.get(pairKey);
      if (list) list.push(run);
      else byPair.set(pairKey, [run]);
    }
  }
  const associations: Association[] = [];
  for (const p of selected.properties) {
    const runs = byPair.get(`${p.name}=${p.value}`);
    if (!runs || runs.length === 0) continue;
    runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    associations.push({ key: p.name, value: p.value, runs });
  }
  return associations;
}
