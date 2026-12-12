import * as React from "react"

import { CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react"

import { cn } from "cn"

/**
 * The shared tree scaffold: the WAI-ARIA tree-view machinery every tree in
 * the family consumes — the row shell (treeitem roles/aria plus the
 * caret/glyph/label/trailing slots), the Expand/Collapse caret idiom, the
 * indent groups, the row tokens, and the keyboard model. Shared exactly
 * once, so trees stop diverging.
 *
 * Per-surface and deliberately NOT shared: node kinds and glyphs,
 * selection semantics, the filter engine, trailing affordances, data
 * assembly (each tree builds its own focusable walk), and URL state.
 */

/**
 * Row-shell tokens, defined once. The density pass put the row metrics
 * here — the label font size and the padding every treeitem row carries
 * (vertical zero; the row shell's inner row sets the height with its
 * min-height, so every row lands on one comfortable height whatever its
 * slot content). The focus ring is the global native outline: the row
 * shell never suppresses it, and an explicit shared ring is deferred.
 */
export const TREE_TOKENS = {
  /** Row shell: the horizontal padding and the label font size every tree
   * renders at; vertical padding is zero — the inner row's min-height
   * (24px, the caret's footprint) is the height. */
  row: "px-1 py-0 text-[11px]",
  /** One indent level: the nested role="group" wrapper. */
  indent: "ml-2.5 border-l pl-1.5",
  /** Glyph size: per-surface icons render at this size. */
  glyph: "size-3.5 shrink-0",
  /** The caret button footprint (and its leaf spacer). */
  caret: "size-6",
  /** The caret glyph inside the button. */
  caretIcon: "size-3",
} as const

/**
 * The disclosure caret — the Expand/Collapse button naming idiom, shared
 * once. A leaf row that should still align under expandable siblings
 * renders a same-width spacer instead.
 */
export function TreeCaret({
  expanded,
  label,
  onToggle,
}: {
  expanded: boolean
  label: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      data-slot="tree-caret"
      tabIndex={-1}
      aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
      className={cn(
        "grid shrink-0 place-items-center text-muted-foreground hover:text-foreground",
        TREE_TOKENS.caret,
      )}
    >
      {expanded ? (
        <CaretDownIcon aria-hidden="true" className={TREE_TOKENS.caretIcon} />
      ) : (
        <CaretRightIcon aria-hidden="true" className={TREE_TOKENS.caretIcon} />
      )}
    </button>
  )
}

/** The caret-width spacer for a leaf row that aligns under folders. */
export function TreeCaretSpacer() {
  return (
    <span className={cn(TREE_TOKENS.caret, "shrink-0")} aria-hidden="true" />
  )
}

export interface TreeRowProps {
  /** Stable node key (data-node-key; the roving-tabindex target). */
  nodeKey: string
  /** aria-level (1-based). */
  level: number
  /** The node can expand/collapse: renders the caret and aria-expanded. */
  expandable?: boolean
  /** The node is expanded: aria-expanded plus aria-owns of the child group. */
  expanded?: boolean
  /** id of the role="group" holding this row's children (aria-owns target). */
  ownsId?: string
  /** aria-selected — a surface passes it for selectable kinds and omits it
   * (undefined) for folder-only kinds. */
  selected?: boolean
  /** id of the label span (aria-labelledby). */
  labelId: string
  /** Extra element ids whose text joins the accessible name (the
   * aria-labelledby list): a surface with visible trailing text (count
   * chips) references it here, so the visible text stays part of the name
   * (axe label-content-name-mismatch). */
  nameExtraIds?: string
  /** The row owns the single Tab stop. */
  isActive: boolean
  /** The caret's accessible-name base (Expand/Collapse ${caretLabel}). */
  caretLabel?: string
  /** Caret toggle (when expandable). */
  onToggle?: () => void
  /** Render a caret-width spacer on this leaf (alignment under folders). */
  leafSpacer?: boolean
  /** Glyph slot (a per-surface icon). */
  glyph?: React.ReactNode
  /** Trailing slot (a per-surface affordance: counts, a remove button). */
  trailing?: React.ReactNode
  /** Label slot content. */
  children: React.ReactNode
  /** The row takes focus (guarded to the row itself, not a child control). */
  onFocusRow: () => void
  /** The row is clicked (guarded to the row itself, not a child control). */
  onRowClick?: (event: React.MouseEvent<HTMLDivElement>) => void
  /** Surface-specific row classes (font size, cursor, selection/drag tint). */
  className?: string
  /** Surface-specific passthrough attributes (title, drag-set markers,
   * pointer handlers). Spread beneath the shared attributes, so the
   * scaffold's roles/aria/tabindex/handlers always win. */
  rowProps?: React.HTMLAttributes<HTMLDivElement> &
    Record<`data-${string}`, string | undefined>
}

/**
 * The row shell: one treeitem carrying the shared a11y scaffold — role,
 * aria-level/expanded/selected/labelledby, aria-owns of the child group,
 * the roving tabindex, and the focus/click guards — around the shared
 * inner row (caret slot, glyph slot, label slot, trailing slot) at the
 * shared row height. Node kinds, glyphs, selection semantics, and trailing
 * affordances stay per-surface (props/children).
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
    // The keyboard model lives on the tree container — useTreeNav owns the
    // focused row's keys — so the row shell carries the click guard only.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events
    <div
      {...rowProps}
      data-slot="tree-row"
      role="treeitem"
      aria-expanded={expandable ? expanded : undefined}
      aria-selected={selected}
      aria-level={level}
      aria-labelledby={nameExtraIds ? `${labelId} ${nameExtraIds}` : labelId}
      {...(expanded && ownsId ? { "aria-owns": ownsId } : {})}
      data-node-key={nodeKey}
      data-expandable={expandable ? "true" : "false"}
      tabIndex={isActive ? 0 : -1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocusRow()
      }}
      onClick={(event) => {
        if (
          (event.target as HTMLElement).closest("[data-node-key]") !==
          event.currentTarget
        ) {
          return
        }
        onRowClick?.(event)
      }}
      className={cn(TREE_TOKENS.row, className)}
    >
      {/* The shared row height lives here: min-h-6 (24px — the caret's
          footprint) with the slots centered inside it, so every row of
          every tree lands on one height whatever its content. */}
      <div className="flex min-h-6 items-center gap-1">
        {expandable ? (
          <TreeCaret
            expanded={!!expanded}
            label={caretLabel ?? ""}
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
  )
}

/** One indent level: the nested role="group" wrapper holding a row's
 * children (the lazy-expand contract — children arrive on first expand). */
export function TreeGroup({
  id,
  children,
  className,
}: {
  id?: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      role="group"
      id={id}
      data-slot="tree-group"
      className={cn(TREE_TOKENS.indent, className)}
    >
      {children}
    </div>
  )
}

/** A focusable tree node in DOM order — each surface's walk builds these.
 * The scaffold consumes the four shared fields; a surface may carry extra
 * payload alongside. */
export interface TreeFocusEntry {
  /** Stable node key: data-node-key and the roving-tabindex target. */
  key: string
  /** The containing node's key, or null for a root. */
  parentKey: string | null
  /** The node can expand/collapse. */
  expandable: boolean
  /** The node is currently expanded. */
  expanded: boolean
}

export interface TreeNavOptions<E extends TreeFocusEntry> {
  /** Focusable nodes in DOM order (the surface's own walk). */
  focusable: E[]
  /** Ref to the scroll container holding the role="tree" element. */
  treeRef: React.RefObject<HTMLElement | null>
  /** The selected node's key, or null — the roving-tabindex fallback. */
  selectionKey: string | null
  /** Toggle a node's expansion (ArrowRight/ArrowLeft, Enter/Space on a
   * folder). The surface adapts the entry to its own toggle signature. */
  onToggleExpand: (entry: E) => void
  /** Activate a node (Enter/Space); the surface decides select vs toggle. */
  onActivate: (entry: E) => void
  /** Surface-specific keys the scaffold does not own. Return true when
   * handled; the navigation keys then take over for the rest. */
  onExtraKey?: (event: React.KeyboardEvent, entry: E) => boolean
}

export interface TreeNav {
  /** The node owning the single Tab stop (roving tabindex). */
  activeNodeKey: string | null
  /** Move focus and the active key to a node. */
  focusNode: (key: string) => void
  /** Sync the active key when a row takes focus. */
  setActiveKey: (key: string) => void
  /** Attach to the role="tree" container's onKeyDown. */
  handleKeyDown: (event: React.KeyboardEvent) => void
  /** Attach to the role="tree" container's onKeyUp (Space activation). */
  handleKeyUp: (event: React.KeyboardEvent) => void
}

/**
 * The tree keyboard model: a single Tab stop roves over the active node,
 * arrows move it, ArrowRight expands a collapsed node (or moves on),
 * ArrowLeft collapses an expanded one (or moves to the parent), Home/End
 * jump, and Enter/Space activate. Space follows native-button semantics —
 * keydown blocks the page scroll, keyup activates. At the navigation
 * boundaries the key is not prevented, so the pane keeps its native
 * scrolling.
 */
export function useTreeNav<E extends TreeFocusEntry>(
  options: TreeNavOptions<E>,
): TreeNav {
  const {
    focusable,
    treeRef,
    selectionKey,
    onToggleExpand,
    onActivate,
    onExtraKey,
  } = options
  const [activeKey, setActiveKey] = React.useState<string | null>(null)

  // Roving tabindex: the active node is the Tab stop. Follows focus; falls
  // back to the selection, then the first node.
  const activeNodeKey = React.useMemo(() => {
    const keys = focusable.map((n) => n.key)
    if (activeKey !== null && keys.includes(activeKey)) return activeKey
    if (selectionKey !== null && keys.includes(selectionKey)) {
      return selectionKey
    }
    return keys[0] ?? null
  }, [activeKey, focusable, selectionKey])

  const focusNode = (key: string) => {
    setActiveKey(key)
    const el = treeRef.current?.querySelector<HTMLElement>(
      `[data-node-key="${key}"]`,
    )
    if (!el) return
    el.focus() // onFocus syncs the active key.
    el.scrollIntoView({ block: "nearest", inline: "nearest" })
  }

  const entryFromEvent = (event: React.SyntheticEvent): E | null => {
    // Interactive children (caret buttons) keep their native activation.
    if ((event.target as HTMLElement).closest("button, a, input")) return null
    const item = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-node-key]",
    )
    if (!item) return null
    const key = item.dataset.nodeKey ?? ""
    return focusable.find((n) => n.key === key) ?? null
  }

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const entry = entryFromEvent(event)
    if (!entry) return
    if (onExtraKey && onExtraKey(event, entry)) return
    const index = focusable.findIndex((n) => n.key === entry.key)
    switch (event.key) {
      case "ArrowDown":
        if (index < focusable.length - 1) {
          event.preventDefault()
          focusNode(focusable[index + 1].key)
        }
        break
      case "ArrowUp":
        if (index > 0) {
          event.preventDefault()
          focusNode(focusable[index - 1].key)
        }
        break
      case "ArrowRight":
        if (entry.expandable && !entry.expanded) {
          event.preventDefault()
          onToggleExpand(entry)
        } else if (index < focusable.length - 1) {
          event.preventDefault()
          focusNode(focusable[index + 1].key)
        }
        break
      case "ArrowLeft":
        if (entry.expanded) {
          event.preventDefault()
          onToggleExpand(entry)
        } else if (entry.parentKey !== null) {
          event.preventDefault()
          focusNode(entry.parentKey)
        }
        break
      case "Home":
        if (focusable.length > 0) {
          event.preventDefault()
          focusNode(focusable[0].key)
        }
        break
      case "End":
        if (focusable.length > 0) {
          event.preventDefault()
          focusNode(focusable[focusable.length - 1].key)
        }
        break
      case "Enter":
        event.preventDefault()
        onActivate(entry)
        break
      case " ":
        // Native-button parity: block the page scroll here; the activation
        // waits for keyup.
        event.preventDefault()
        break
    }
  }

  const handleKeyUp = (event: React.KeyboardEvent) => {
    if (event.key !== " ") return
    const entry = entryFromEvent(event)
    if (entry) onActivate(entry)
  }

  return { activeNodeKey, focusNode, setActiveKey, handleKeyDown, handleKeyUp }
}
