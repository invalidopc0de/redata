import { beforeEach, describe, expect, it } from 'vitest';
import { loadFavoriteSystems, toggleFavoriteSystem } from './favoriteSystems';

// The favorite-systems persistence (run-browser): the starred system ids
// ride localStorage in star order, with the saved views' tolerance for
// a missing or corrupt payload.

// This jsdom build ships no localStorage; install an in-memory stand-in
// (the one savedViews.test.ts uses) so the persistence path is exercised.
function installLocalStorageStub(): Storage {
  let store: Record<string, string> = {};
  const stub = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  } as Storage;
  Object.defineProperty(window, 'localStorage', {
    value: stub,
    configurable: true,
    writable: true,
  });
  return stub;
}

beforeEach(() => {
  installLocalStorageStub().clear();
});

describe('favorite systems persistence', () => {
  it('starts empty', () => {
    expect(loadFavoriteSystems()).toEqual([]);
  });

  it('stars and unstars a system, persisted in star order', () => {
    toggleFavoriteSystem('s1');
    toggleFavoriteSystem('s2');
    expect(loadFavoriteSystems()).toEqual(['s1', 's2']);

    toggleFavoriteSystem('s1');
    expect(loadFavoriteSystems()).toEqual(['s2']);

    toggleFavoriteSystem('s1');
    expect(loadFavoriteSystems()).toEqual(['s2', 's1']);
  });

  it('tolerates a corrupt payload as no favorites', () => {
    window.localStorage.setItem('redata.favoriteSystems.v1', '{not json');
    expect(loadFavoriteSystems()).toEqual([]);
  });

  it('tolerates a payload that is not a list of ids', () => {
    window.localStorage.setItem(
      'redata.favoriteSystems.v1',
      JSON.stringify({ s1: true }),
    );
    expect(loadFavoriteSystems()).toEqual([]);
    window.localStorage.setItem(
      'redata.favoriteSystems.v1',
      JSON.stringify(['s1', 42, null]),
    );
    expect(loadFavoriteSystems()).toEqual(['s1']);
  });
});
