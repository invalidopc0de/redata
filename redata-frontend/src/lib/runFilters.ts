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
