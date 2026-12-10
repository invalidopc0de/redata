import { describe, expect, it } from 'vitest';
import {
  emptyBrowserState,
  hasActiveFilters,
  parseBrowserState,
  rangeFrom,
  serializeBrowserState,
  toggleProp,
  type BrowserState,
} from './browserState';

describe('browserState URL round-trip', () => {
  it('parses an empty address into the empty state', () => {
    const state = parseBrowserState(new URLSearchParams());
    expect(state).toEqual(emptyBrowserState);
  });

  it('round-trips every filter piece through serialize → parse', () => {
    const state: BrowserState = {
      q: 'V42',
      range: '7d',
      props: [
        { key: 'vehicle', value: 'V42' },
        { key: 'test-type', value: 'static fire' },
      ],
      group: 'g-1',
      system: 's-1',
      run: 'r-1',
      view: 'my view',
    };
    const parsed = parseBrowserState(serializeBrowserState(state));
    expect(parsed).toEqual(state);
  });

  it('omits empty values so the address stays clean', () => {
    const params = serializeBrowserState({
      ...emptyBrowserState,
      q: 'x',
    });
    expect([...params.keys()]).toEqual(['q']);
  });

  it('splits prop pairs on the first = (values may contain =)', () => {
    const state = parseBrowserState(
      new URLSearchParams('prop=vehicle=V42=extra'),
    );
    expect(state.props).toEqual([{ key: 'vehicle', value: 'V42=extra' }]);
  });

  it('drops malformed prop pairs (no key)', () => {
    const state = parseBrowserState(new URLSearchParams('prop==V42'));
    expect(state.props).toEqual([]);
  });

  it('treats an unknown range as all', () => {
    const state = parseBrowserState(new URLSearchParams('range=90d'));
    expect(state.range).toBe('all');
  });
});

describe('hasActiveFilters', () => {
  it('is false for the empty state and for a selection alone', () => {
    expect(hasActiveFilters(emptyBrowserState)).toBe(false);
    expect(hasActiveFilters({ ...emptyBrowserState, run: 'r-1' })).toBe(false);
  });

  it('is true for each filter kind', () => {
    expect(hasActiveFilters({ ...emptyBrowserState, q: ' x ' })).toBe(true);
    expect(hasActiveFilters({ ...emptyBrowserState, range: '30d' })).toBe(true);
    expect(
      hasActiveFilters({ ...emptyBrowserState, props: [{ key: 'k', value: 'v' }] }),
    ).toBe(true);
    expect(hasActiveFilters({ ...emptyBrowserState, group: 'g' })).toBe(true);
    expect(hasActiveFilters({ ...emptyBrowserState, system: 's' })).toBe(true);
  });
});

describe('rangeFrom', () => {
  const now = new Date('2026-12-10T12:00:00Z');

  it('has no bound for all', () => {
    expect(rangeFrom('all', now)).toBeUndefined();
  });

  it('subtracts the window for 7d and 30d', () => {
    expect(rangeFrom('7d', now)).toBe('2026-12-03T12:00:00.000Z');
    expect(rangeFrom('30d', now)).toBe('2026-11-10T12:00:00.000Z');
  });
});

describe('toggleProp', () => {
  const prop = { key: 'vehicle', value: 'V42' };

  it('adds when absent', () => {
    expect(toggleProp([], prop)).toEqual([prop]);
  });

  it('removes when present (same key AND value)', () => {
    expect(toggleProp([prop], prop)).toEqual([]);
  });

  it('keeps other keys untouched', () => {
    const other = { key: 'test-type', value: 'static' };
    expect(toggleProp([other], prop)).toEqual([other, prop]);
  });
});
