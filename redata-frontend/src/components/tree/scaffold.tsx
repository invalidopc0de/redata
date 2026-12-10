import { type ReactNode } from 'react';
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react';
import { TREE_TOKENS } from '@/components/tree/tokens';
import { cn } from '@/lib/utils';

/**
 * The shared tree scaffold (run-browser Amendment A1): the WAI-ARIA
 * tree-view machinery both the explore channel tree and the run browser's
 * discovery tree consume. Shared exactly once — the row shell (treeitem
 * roles/aria plus the caret/glyph/label/trailing slots), the
 * Expand/Collapse caret idiom, and the indent groups. The keyboard model
 * lives in useTreeNav.ts and the row-shell tokens in tokens.ts.
 *
 * Per-surface and deliberately NOT shared: node kinds and glyphs,
 * selection semantics, the filter engine, trailing affordances, data
 * assembly (each tree builds its own focusable walk), and URL state.
 */

/**
 * The disclosure caret — the Expand/Collapse button naming idiom, shared
 * once. A leaf row that should still align under expandable siblings
 * renders a same-width spacer instead (the channel tree's channel rows).
 */
export function TreeCaret({
  expanded,
  label,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        'grid shrink-0 place-items-center text-muted-foreground hover:text-foreground',
        TREE_TOKENS.caret,
      )}
    >
      {expanded ? (
        <CaretDownIcon aria-hidden="true" className={TREE_TOKENS.caretIcon} />
      ) : (
        <CaretRightIcon aria-hidden="true" className={TREE_TOKENS.caretIcon} />
      )}
    </button>
  );
}

/** The caret-width spacer for a leaf row that aligns under folders. */
export function TreeCaretSpacer() {
  return (
    <span
      className={cn(TREE_TOKENS.caret, 'shrink-0')}
      aria-hidden="true"
    />
  );
}

export interface TreeRowProps {
  /** Stable node key (data-node-key; the roving-tabindex target). */
  nodeKey: string;
  /** aria-level (1-based). */
  level: number;
  /** The node can expand/collapse: renders the caret and aria-expanded. */
  expandable?: boolean;
  /** The node is expanded: aria-expanded plus aria-owns of the child group. */
  expanded?: boolean;
  /** id of the role="group" holding this row's children (aria-owns target). */
  ownsId?: string;
  /** aria-selected — a surface passes it for selectable kinds and omits it
   * (undefined) for folder-only kinds. */
  selected?: boolean;
  /** id of the label span (aria-labelledby). */
  labelId: string;
  /** Extra element ids whose text joins the accessible name (the
   * aria-labelledby list): a surface with visible trailing text (the
   * browser tree's run-count chips) references it here, so the visible
   * text stays part of the name (axe label-content-name-mismatch). */
  nameExtraIds?: string;
  /** The row owns the single Tab stop. */
  isActive: boolean;
  /** The caret's accessible-name base (Expand/Collapse ${caretLabel}). */
  caretLabel?: string;
  /** Caret toggle (when expandable). */
  onToggle?: () => void;
  /** Render a caret-width spacer on this leaf (alignment under folders). */
  leafSpacer?: boolean;
  /** Glyph slot (a per-surface icon). */
  glyph?: ReactNode;
  /** Trailing slot (a per-surface affordance: counts, a remove button). */
  trailing?: ReactNode;
  /** Label slot content. */
  children: ReactNode;
  /** The row takes focus (guarded to the row itself, not a child control). */
  onFocusRow: () => void;
  /** The row is clicked (guarded to the row itself, not a child control). */
  onRowClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  /** Surface-specific row classes (font size, cursor, selection/drag tint). */
  className?: string;
  /** Surface-specific passthrough attributes (title, data-in-drag-set,
   * onPointerDown). Spread beneath the shared attributes, so the scaffold's
   * roles/aria/tabindex/handlers always win. */
  rowProps?: React.HTMLAttributes<HTMLDivElement> &
    Record<`data-${string}`, string | undefined>;
}

/**
 * The row shell (run-browser Amendment A1): one treeitem carrying the
 * shared a11y scaffold — role, aria-level/expanded/selected/labelledby,
 * aria-owns of the child group, the roving tabindex, and the focus/click
 * guards — around the shared inner row (caret slot, glyph slot, label slot,
 * trailing slot) at the shared row height. Node kinds, glyphs, selection
 * semantics, and trailing affordances stay per-surface (props/children).
 *
 * Row-only treeitems with aria-owns groups keep each treeitem's accessible
 * name to just its row (the axe label-content-name-mismatch lesson).
 */
export function TreeRow({
  nodeKey,
  level,
  expandable,
  expanded,
  ownsId,
  selected,
  labelId,
  nameExtraIds,
  isActive,
  caretLabel,
  onToggle,
  leafSpacer,
  glyph,
  trailing,
  children,
  onFocusRow,
  onRowClick,
  className,
  rowProps,
}: TreeRowProps) {
  return (
    <div
      {...rowProps}
      role="treeitem"
      aria-expanded={expandable ? expanded : undefined}
      aria-selected={selected}
      aria-level={level}
      aria-labelledby={nameExtraIds ? `${labelId} ${nameExtraIds}` : labelId}
      {...(expanded && ownsId ? { 'aria-owns': ownsId } : {})}
      data-node-key={nodeKey}
      data-expandable={expandable ? 'true' : 'false'}
      tabIndex={isActive ? 0 : -1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocusRow();
      }}
      onClick={(event) => {
        if (
          (event.target as HTMLElement).closest('[data-node-key]') !==
          event.currentTarget
        ) {
          return;
        }
        onRowClick?.(event);
      }}
      className={cn(TREE_TOKENS.row, className)}
    >
      {/* The shared row height lives here: min-h-6 (24px — the caret's
          footprint) with the slots centered inside it, so every row of
          both trees lands on one height whatever its content. */}
      <div className="flex min-h-6 items-center gap-1">
        {expandable ? (
          <TreeCaret
            expanded={!!expanded}
            label={caretLabel ?? ''}
            onToggle={() => onToggle?.()}
          />
        ) : leafSpacer ? (
          <TreeCaretSpacer />
        ) : null}
        {glyph}
        <span className="truncate" id={labelId}>
          {children}
        </span>
        {trailing}
      </div>
    </div>
  );
}

/** One indent level: the nested role="group" wrapper holding a row's
 * children (the lazy-expand contract — children arrive on first expand). */
export function TreeGroup({
  id,
  children,
  className,
}: {
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="group" id={id} className={cn(TREE_TOKENS.indent, className)}>
      {children}
    </div>
  );
}
