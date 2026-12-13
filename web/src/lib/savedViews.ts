// Saved views (run-browser D6): named filter combinations. The URL is
// the source of truth — a view stores its param set, and applying one
// writes those params (plus the view's name) to the address. The views
// and hidden presets ride the per-user state bundle (auth design: "Per-
// user state"); the helpers here are the pure list updates — the caller
// owns the bundle.

export interface SavedView {
  name: string;
  /** The view's filter params as a URLSearchParams string (no `view`
   * param — the name lives in the address separately). */
  params: string;
}

/** Code-defined presets (D6): they render alongside user-saved ones.
 * "This month" maps to the 30d quick-range — the segmented control's
 * windows are all/7d/30d, and 30d is the closest standing window. */
export const PRESET_VIEWS: SavedView[] = [
  { name: 'HITL — this month', params: 'q=HITL&range=30d' },
  { name: 'Vehicle V42', params: 'q=V42' },
];

/** Save (or overwrite) a view under `name` — the pure list update. The
 * `view` param never rides along — a view stores filters, not its own
 * name. An empty name changes nothing. */
export function saveView(
  views: SavedView[],
  name: string,
  params: URLSearchParams,
): SavedView[] {
  const trimmed = name.trim();
  if (!trimmed) return views;
  const copy = new URLSearchParams(params);
  copy.delete('view');
  const entry: SavedView = { name: trimmed, params: copy.toString() };
  const next = views.filter((v) => v.name !== trimmed);
  next.push(entry);
  next.sort((a, b) => a.name.localeCompare(b.name));
  return next;
}

/** Remove a user-saved view — the pure list update. */
export function deleteView(
  views: SavedView[],
  name: string,
): SavedView[] {
  return views.filter((v) => v.name !== name);
}

/** Hide a preset by name — the pure list update. Hiding is one-way in
 * v1 — there is no restore UI. */
export function hidePreset(hidden: string[], name: string): string[] {
  if (hidden.includes(name)) return hidden;
  return [...hidden, name];
}

/** True when `name` collides with a preset view's name. Saving under it
 * would render two same-named chips (and, before the chip keys were
 * origin-namespaced, collide their React keys), so the save is rejected. */
export function collidesWithPreset(name: string): boolean {
  return PRESET_VIEWS.some((v) => v.name === name);
}

/** A view's params parsed back (for applying + for the active check). */
export function viewParams(view: SavedView): URLSearchParams {
  return new URLSearchParams(view.params);
}

/** True when the address's filter params are exactly the view's (the
 * `view` param itself excluded — it names the chip, not a filter). */
export function paramsMatchView(
  current: URLSearchParams,
  view: SavedView,
): boolean {
  const now = new URLSearchParams(current);
  now.delete('view');
  const then = viewParams(view);
  const nowKeys = [...now.keys()].sort();
  const thenKeys = [...then.keys()].sort();
  if (nowKeys.length !== thenKeys.length) return false;
  return nowKeys.every((key, i) => {
    if (key !== thenKeys[i]) return false;
    const a = now.getAll(key).sort();
    const b = then.getAll(key).sort();
    return a.length === b.length && a.every((v, j) => v === b[j]);
  });
}
