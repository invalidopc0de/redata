// Saved views (run-browser D6): named filter combinations. The URL is
// the source of truth — a view stores its param set, and applying one
// writes those params (plus the view's name) to the address. v1
// persistence is localStorage (name → param set); server-side saved
// views are a deferred follow-on (they want the auth slice's identity
// to mean anything).

export interface SavedView {
  name: string;
  /** The view's filter params as a URLSearchParams string (no `view`
   * param — the name lives in the address separately). */
  params: string;
}

const STORAGE_KEY = 'redata.savedViews.v1';

// Hidden preset names ride their own key: the views key holds SavedView
// objects, and one key carrying two shapes would only muddy the
// corrupt-payload fallbacks.
const HIDDEN_PRESETS_KEY = 'redata.hiddenPresets.v1';

/** Code-defined presets (D6): they render alongside user-saved ones.
 * "This month" maps to the 30d quick-range — the segmented control's
 * windows are all/7d/30d, and 30d is the closest standing window. */
export const PRESET_VIEWS: SavedView[] = [
  { name: 'HITL — this month', params: 'q=HITL&range=30d' },
  { name: 'Vehicle V42', params: 'q=V42' },
];

function isSavedView(value: unknown): value is SavedView {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.name === 'string' && typeof record.params === 'string';
}

/** The user-saved views from localStorage ([] when absent or corrupt —
 * a bad payload must not brick the pane). */
export function loadSavedViews(): SavedView[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSavedView);
  } catch {
    return [];
  }
}

function store(views: SavedView[]): SavedView[] {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(views));
  } catch {
    // A full/blocked storage degrades to session-only views; the URL
    // still carries the active one.
  }
  return views;
}

/** Save (or overwrite) a view under `name`; returns the updated list.
 * The `view` param never rides along — a view stores filters, not its
 * own name. */
export function saveView(name: string, params: URLSearchParams): SavedView[] {
  const trimmed = name.trim();
  if (!trimmed) return loadSavedViews();
  const copy = new URLSearchParams(params);
  copy.delete('view');
  const entry: SavedView = { name: trimmed, params: copy.toString() };
  const views = loadSavedViews().filter((v) => v.name !== trimmed);
  views.push(entry);
  views.sort((a, b) => a.name.localeCompare(b.name));
  return store(views);
}

/** Remove a user-saved view; returns the updated list. */
export function deleteView(name: string): SavedView[] {
  const views = loadSavedViews().filter((v) => v.name !== name);
  return store(views);
}

/** The hidden preset names ([] when absent or corrupt — the same
 *  tolerance as the views list). */
export function loadHiddenPresets(): string[] {
  try {
    const raw = window.localStorage.getItem(HIDDEN_PRESETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((name): name is string => typeof name === 'string');
  } catch {
    return [];
  }
}

/** Hide a preset by name; returns the updated hidden list. Hiding is
 *  one-way in v1 — there is no restore UI, so a hidden preset stays
 *  hidden until the browser's storage is cleared. */
export function hidePreset(name: string): string[] {
  const hidden = loadHiddenPresets();
  if (hidden.includes(name)) return hidden;
  const next = [...hidden, name];
  try {
    window.localStorage.setItem(HIDDEN_PRESETS_KEY, JSON.stringify(next));
  } catch {
    // Same degradation as the views list: a full/blocked storage hides
    // the preset for this session only.
  }
  return next;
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
