/**
 * Row-shell tokens, defined once (run-browser Amendment A1). Both trees
 * consume them, so the two stop diverging: the density pass put the row
 * metrics here — the label font size and the padding every treeitem row
 * carries (vertical zero; the scaffold's shared inner row sets the
 * height with its min-height, so every row lands on one comfortable
 * height whatever its slot content). The focus ring is the global native
 * outline (index.css `outline-ring/50`): the row shell never suppresses
 * it, and an explicit shared ring is deferred.
 */
export const TREE_TOKENS = {
  /** Row shell: the horizontal padding and the label font size both
   *  trees render at; vertical padding is zero — the inner row's
   *  min-height (24px, the caret's footprint) is the height. */
  row: 'px-1 py-0 text-[11px]',
  /** One indent level: the nested role="group" wrapper. */
  indent: 'ml-2.5 border-l pl-1.5',
  /** Glyph size: per-surface icons render at this size. */
  glyph: 'size-3.5 shrink-0',
  /** The caret button footprint (and its leaf spacer). */
  caret: 'size-6',
  /** The caret glyph inside the button. */
  caretIcon: 'size-3',
} as const;
