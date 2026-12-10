// The run browser's URL state (run-browser D4): every filter piece and the
// selection serialize to query params — shareable, surviving refresh. This
// is the single source of truth: components read the parsed state and write
// it back through the page's setSearchParams (filter tweaks replaceState,
// selection pushes). The runs page's old URL-driven-filter idiom extends
// here: q, range, prop pairs, group, system, run, view.
export type DateRange = 'all' | '7d' | '30d';

export const DATE_RANGES: { value: DateRange; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
];

/** One selected property facet value: an exact key/value pair. */
export interface PropFilter {
  key: string;
  value: string;
}

export interface BrowserState {
  /** Case-insensitive search over run names, system names, property values. */
  q: string;
  /** Date quick-range window. */
  range: DateRange;
  /** Selected property values (OR within a key, AND across keys). */
  props: PropFilter[];
  /** Selected group id ('' = none); the server rolls up the subtree. */
  group: string;
  /** Selected system id ('' = none). */
  system: string;
  /** Selected run id ('' = none). */
  run: string;
  /** Active saved-view name ('' = none). */
  view: string;
}

export const emptyBrowserState: BrowserState = {
  q: '',
  range: 'all',
  props: [],
  group: '',
  system: '',
  run: '',
  view: '',
};

/** True when any discovery filter (not the selection) is active. */
export function hasActiveFilters(state: BrowserState): boolean {
  return Boolean(
    state.q.trim() ||
      state.range !== 'all' ||
      state.props.length > 0 ||
      state.group ||
      state.system,
  );
}

function parseRange(raw: string | null): DateRange {
  return raw === '7d' || raw === '30d' ? raw : 'all';
}

/** Parse prop pairs: repeated `prop=key=value` params, split on the first
 * `=` (values may contain `=`; keys may not be empty). */
function parseProps(params: URLSearchParams): PropFilter[] {
  const props: PropFilter[] = [];
  for (const raw of params.getAll('prop')) {
    const eq = raw.indexOf('=');
    if (eq <= 0) continue;
    props.push({ key: raw.slice(0, eq), value: raw.slice(eq + 1) });
  }
  return props;
}

export function parseBrowserState(params: URLSearchParams): BrowserState {
  return {
    q: params.get('q') ?? '',
    range: parseRange(params.get('range')),
    props: parseProps(params),
    group: params.get('group') ?? '',
    system: params.get('system') ?? '',
    run: params.get('run') ?? '',
    view: params.get('view') ?? '',
  };
}

/** Serialize to query params, omitting empty values so the address stays
 * clean. Order is stable: q, range, props, group, system, run, view. */
export function serializeBrowserState(state: BrowserState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.range !== 'all') params.set('range', state.range);
  for (const prop of state.props) {
    if (prop.key) params.append('prop', `${prop.key}=${prop.value}`);
  }
  if (state.group) params.set('group', state.group);
  if (state.system) params.set('system', state.system);
  if (state.run) params.set('run', state.run);
  if (state.view) params.set('view', state.view);
  return params;
}

/** The inclusive "created from" instant for a quick-range, as the server's
 * `from` filter wants it (RFC3339). 'all' has no bound. `now` is injectable
 * so the boundary math stays unit-testable. */
export function rangeFrom(range: DateRange, now: Date): string | undefined {
  if (range === 'all') return undefined;
  const days = range === '7d' ? 7 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

/** Toggle a prop selection: adding when absent, removing when present
 * (the facet chip's click semantics). */
export function toggleProp(props: PropFilter[], prop: PropFilter): PropFilter[] {
  const exists = props.some(
    (p) => p.key === prop.key && p.value === prop.value,
  );
  if (exists) {
    return props.filter((p) => !(p.key === prop.key && p.value === prop.value));
  }
  return [...props, prop];
}
