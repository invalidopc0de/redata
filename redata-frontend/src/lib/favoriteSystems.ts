// Favorite systems (run-browser): the systems the user pinned to the
// discovery tree's top section, in star order. The ids ride the per-user
// state bundle (auth design: "Per-user state"); this is the pure list
// update — the caller owns the bundle.

/** Add or remove `systemId` from the favorites; returns the updated
 *  list. Star order rides the array: a re-star moves the system to the
 *  end. */
export function toggleFavoriteSystem(
  current: string[],
  systemId: string,
): string[] {
  return current.includes(systemId)
    ? current.filter((id) => id !== systemId)
    : [...current, systemId];
}
