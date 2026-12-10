// Shared run-matching predicates (run-browser D3): the search/property
// filter math over the bounded fetched metadata set. Pure and side-effect
// free so the matching logic is unit-testable without mounting React.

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
 * several pairs under one key OR them (a saved view or a shared address
 * may carry them), so a key matches when the run carries ANY of its
 * selected values. */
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
