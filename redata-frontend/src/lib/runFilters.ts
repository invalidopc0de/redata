// Client-side run-list filter state (the Runs page's filter bar). Shared by
// RunFilterBar (the controls) and Home (the filtering + count line) so the
// component file exports only the component.
export interface RunFilters {
  /** Case-insensitive substring of the run name. */
  q: string;
  /** System id; '' = all systems. */
  system: string;
  /** Inclusive "created from" day, YYYY-MM-DD; '' = unset. */
  from: string;
  /** Inclusive "created to" day, YYYY-MM-DD; '' = unset. */
  to: string;
}

export const emptyRunFilters: RunFilters = {
  q: '',
  system: '',
  from: '',
  to: '',
};

export function isRunFiltersActive(filters: RunFilters): boolean {
  return Boolean(
    filters.q.trim() || filters.system || filters.from || filters.to,
  );
}

/** The run-list fields the filters read (a GraphQL `Run` fits as-is). */
export interface FilterableRun {
  name: string;
  createdAt: string;
  system?: { id: string } | null;
}

// Pure predicate over the filters: every active filter combines (AND), and
// the date bounds are inclusive LOCAL days around each run's createdAt.
// Extracted from the page so the off-by-one-prone boundary math is unit
// testable without mounting React.
export function runFilterPredicate(
  filters: RunFilters,
): (run: FilterableRun) => boolean {
  const query = filters.q.trim().toLowerCase();
  const fromTs = filters.from
    ? new Date(`${filters.from}T00:00:00`).getTime()
    : null;
  const toTs = filters.to
    ? new Date(`${filters.to}T23:59:59.999`).getTime()
    : null;
  return (run) => {
    if (query && !run.name.toLowerCase().includes(query)) return false;
    if (filters.system && run.system?.id !== filters.system) return false;
    const created = new Date(run.createdAt).getTime();
    if (fromTs !== null && created < fromTs) return false;
    if (toTs !== null && created > toTs) return false;
    return true;
  };
}
