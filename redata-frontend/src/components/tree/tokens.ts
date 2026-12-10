/**
 * Row-shell tokens, defined once (run-browser Amendment A1). The future
 * density pass adopts these across the app's surfaces; until then both
 * trees consume them, so the two stop diverging. The focus ring is the
 * global native outline (index.css `outline-ring/50`): the row shell never
 * suppresses it, and an explicit shared ring is deferred to the density
 * pass.
 */
export const TREE_TOKENS = {
  /** Row height: the padding every treeitem row carries. */
  row: 'px-1 py-0.5',
  /** One indent level: the nested role="group" wrapper. */
  indent: 'ml-2.5 border-l pl-1.5',
  /** Glyph size: per-surface icons render at this size. */
  glyph: 'size-3.5 shrink-0',
  /** The caret button footprint (and its leaf spacer). */
  caret: 'size-6',
  /** The caret glyph inside the button. */
  caretIcon: 'size-3',
} as const;
