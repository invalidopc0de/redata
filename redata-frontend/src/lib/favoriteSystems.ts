// Favorite systems (run-browser): the
// systems the user pinned to the discovery tree's top section, in star
// order. v1 persistence is localStorage (the id list) — the idiom saved
// views and hidden presets already set; server-side favorites wait on
// the auth slice's identity (per-user meaning).

const STORAGE_KEY = 'redata.favoriteSystems.v1';

/** The favorited system ids ([] when absent or corrupt — a bad payload
 *  must not brick the tree). */
export function loadFavoriteSystems(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return [];
  }
}

/** Add or remove `systemId` from the favorites; returns the updated
 *  list. Star order rides the array: a re-star moves the system to the
 *  end. */
export function toggleFavoriteSystem(systemId: string): string[] {
  const current = loadFavoriteSystems();
  const next = current.includes(systemId)
    ? current.filter((id) => id !== systemId)
    : [...current, systemId];
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Same degradation as the saved views: a full/blocked storage keeps
    // the favorites for this session only.
  }
  return next;
}
