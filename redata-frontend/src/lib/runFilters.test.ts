import { describe, expect, it } from 'vitest';
import {
  emptyRunFilters,
  isRunFiltersActive,
  runFilterPredicate,
  type FilterableRun,
  type RunFilters,
} from './runFilters';

// Local-noon references: the local calendar day is stable across timezones,
// so inclusive-bound assertions don't depend on the machine's TZ.
const atLocalNoon = (year: number, month: number, day: number) =>
  new Date(year, month - 1, day, 12, 0, 0).toISOString();

const makeRun = (over: Partial<FilterableRun> = {}): FilterableRun => ({
  name: 'static fire #1',
  createdAt: atLocalNoon(2026, 12, 6),
  system: { id: 'sys-1' },
  ...over,
});

const filters = (over: Partial<RunFilters> = {}): RunFilters => ({
  ...emptyRunFilters,
  ...over,
});

describe('isRunFiltersActive', () => {
  it('is inactive with no filters', () => {
    expect(isRunFiltersActive(emptyRunFilters)).toBe(false);
  });

  it('ignores a whitespace-only name', () => {
    expect(isRunFiltersActive(filters({ q: '   ' }))).toBe(false);
  });

  it('is active with any single filter set', () => {
    expect(isRunFiltersActive(filters({ q: 'fire' }))).toBe(true);
    expect(isRunFiltersActive(filters({ system: 'sys-1' }))).toBe(true);
    expect(isRunFiltersActive(filters({ from: '2026-12-01' }))).toBe(true);
    expect(isRunFiltersActive(filters({ to: '2026-12-31' }))).toBe(true);
  });
});

describe('runFilterPredicate', () => {
  it('passes every run with no filters', () => {
    expect(runFilterPredicate(emptyRunFilters)(makeRun())).toBe(true);
  });

  it('matches names case-insensitively and ignores padding', () => {
    const p = runFilterPredicate(filters({ q: '  FIRE ' }));
    expect(p(makeRun({ name: 'Static Fire #1 rerun' }))).toBe(true);
    expect(p(makeRun({ name: 'brake rig' }))).toBe(false);
  });

  it('treats a whitespace-only name as no name filter', () => {
    expect(runFilterPredicate(filters({ q: ' ' }))(makeRun())).toBe(true);
  });

  it('filters by system id', () => {
    const p = runFilterPredicate(filters({ system: 'sys-2' }));
    expect(p(makeRun({ system: { id: 'sys-2' } }))).toBe(true);
    expect(p(makeRun({ system: { id: 'sys-1' } }))).toBe(false);
    expect(p(makeRun({ system: null }))).toBe(false);
  });

  it('keeps system-less runs when no system filter is set', () => {
    expect(runFilterPredicate(emptyRunFilters)(makeRun({ system: null }))).toBe(
      true,
    );
  });

  it('includes the from day but excludes earlier ones', () => {
    const p = runFilterPredicate(filters({ from: '2026-12-06' }));
    expect(p(makeRun())).toBe(true); // local noon on the from day
    expect(p(makeRun({ createdAt: atLocalNoon(2026, 12, 5) }))).toBe(false);
  });

  it('includes the to day but excludes later ones', () => {
    const p = runFilterPredicate(filters({ to: '2026-12-06' }));
    expect(p(makeRun())).toBe(true);
    expect(p(makeRun({ createdAt: atLocalNoon(2026, 12, 7) }))).toBe(false);
  });

  it('combines name, system and range with AND', () => {
    const p = runFilterPredicate(
      filters({
        q: 'fire',
        system: 'sys-1',
        from: '2026-12-01',
        to: '2026-12-31',
      }),
    );
    expect(p(makeRun())).toBe(true);
    expect(p(makeRun({ name: 'brake rig' }))).toBe(false);
    expect(p(makeRun({ system: { id: 'sys-9' } }))).toBe(false);
    expect(p(makeRun({ createdAt: atLocalNoon(2026, 12, 31) }))).toBe(true);
    expect(p(makeRun({ createdAt: atLocalNoon(2027, 1, 1) }))).toBe(false);
  });
});
