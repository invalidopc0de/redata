import { describe, expect, it } from 'vitest';
import { toggleFavoriteSystem } from './favoriteSystems';

// The favorite-systems list update (run-browser): the starred ids ride
// the per-user state bundle (auth design: "Per-user state"), and the
// helper is the pure toggle — star order rides the array.

describe('toggleFavoriteSystem', () => {
  it('stars and unstars, keeping star order', () => {
    let favorites = toggleFavoriteSystem([], 's1');
    favorites = toggleFavoriteSystem(favorites, 's2');
    expect(favorites).toEqual(['s1', 's2']);

    favorites = toggleFavoriteSystem(favorites, 's1');
    expect(favorites).toEqual(['s2']);

    // A re-star moves the system to the end.
    favorites = toggleFavoriteSystem(favorites, 's1');
    expect(favorites).toEqual(['s2', 's1']);
  });

  it('never mutates the current list', () => {
    const current = ['s1'];
    toggleFavoriteSystem(current, 's2');
    expect(current).toEqual(['s1']);
  });
});
