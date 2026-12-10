import { useMemo, useState } from 'react';

/** A focusable tree node in DOM order — each surface's walk builds these.
 * The scaffold consumes the four shared fields; a surface may carry extra
 * payload (the channel tree's node ref, the browser's run id) alongside. */
export interface TreeFocusEntry {
  /** Stable node key: data-node-key and the roving-tabindex target. */
  key: string;
  /** The containing node's key, or null for a root. */
  parentKey: string | null;
  /** The node can expand/collapse. */
  expandable: boolean;
  /** The node is currently expanded. */
  expanded: boolean;
}

export interface TreeNavOptions<E extends TreeFocusEntry> {
  /** Focusable nodes in DOM order (the surface's own walk). */
  focusable: E[];
  /** Ref to the scroll container holding the role="tree" element. */
  treeRef: React.RefObject<HTMLElement | null>;
  /** The selected node's key, or null — the roving-tabindex fallback. */
  selectionKey: string | null;
  /** Toggle a node's expansion (ArrowRight/ArrowLeft, Enter/Space on a
   * folder). The surface adapts the entry to its own toggle signature. */
  onToggleExpand: (entry: E) => void;
  /** Activate a node (Enter/Space); the surface decides select vs toggle. */
  onActivate: (entry: E) => void;
  /** Surface-specific keys the scaffold does not own (the channel tree's
   * Delete/Backspace and Escape). Return true when handled; the navigation
   * keys then take over for the rest. */
  onExtraKey?: (event: React.KeyboardEvent, entry: E) => boolean;
}

export interface TreeNav {
  /** The node owning the single Tab stop (roving tabindex). */
  activeNodeKey: string | null;
  /** Move focus and the active key to a node. */
  focusNode: (key: string) => void;
  /** Sync the active key when a row takes focus. */
  setActiveKey: (key: string) => void;
  /** Attach to the role="tree" container's onKeyDown. */
  handleKeyDown: (event: React.KeyboardEvent) => void;
  /** Attach to the role="tree" container's onKeyUp (Space activation). */
  handleKeyUp: (event: React.KeyboardEvent) => void;
}

/**
 * The tree keyboard model (run-browser Amendment A1, "as ChannelTree
 * implements it"): a single Tab stop roves over the active node, arrows
 * move it, ArrowRight expands a collapsed node (or moves on), ArrowLeft
 * collapses an expanded one (or moves to the parent), Home/End jump, and
 * Enter/Space activate. Space follows native-button semantics — keydown
 * blocks the page scroll, keyup activates. At the navigation boundaries
 * the key is not prevented, so the pane keeps its native scrolling.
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
  } = options;
  const [activeKey, setActiveKey] = useState<string | null>(null);

  // Roving tabindex: the active node is the Tab stop. Follows focus; falls
  // back to the selection, then the first node.
  const activeNodeKey = useMemo(() => {
    const keys = focusable.map((n) => n.key);
    if (activeKey !== null && keys.includes(activeKey)) return activeKey;
    if (selectionKey !== null && keys.includes(selectionKey)) {
      return selectionKey;
    }
    return keys[0] ?? null;
  }, [activeKey, focusable, selectionKey]);

  const focusNode = (key: string) => {
    setActiveKey(key);
    const el = treeRef.current?.querySelector<HTMLElement>(
      `[data-node-key="${key}"]`,
    );
    if (!el) return;
    el.focus(); // onFocus syncs the active key.
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const entryFromEvent = (event: React.SyntheticEvent): E | null => {
    // Interactive children (caret buttons) keep their native activation.
    if ((event.target as HTMLElement).closest('button, a, input')) return null;
    const item = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-node-key]',
    );
    if (!item) return null;
    const key = item.dataset.nodeKey ?? '';
    return focusable.find((n) => n.key === key) ?? null;
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const entry = entryFromEvent(event);
    if (!entry) return;
    if (onExtraKey && onExtraKey(event, entry)) return;
    const index = focusable.findIndex((n) => n.key === entry.key);
    switch (event.key) {
      case 'ArrowDown':
        if (index < focusable.length - 1) {
          event.preventDefault();
          focusNode(focusable[index + 1].key);
        }
        break;
      case 'ArrowUp':
        if (index > 0) {
          event.preventDefault();
          focusNode(focusable[index - 1].key);
        }
        break;
      case 'ArrowRight':
        if (entry.expandable && !entry.expanded) {
          event.preventDefault();
          onToggleExpand(entry);
        } else if (index < focusable.length - 1) {
          event.preventDefault();
          focusNode(focusable[index + 1].key);
        }
        break;
      case 'ArrowLeft':
        if (entry.expanded) {
          event.preventDefault();
          onToggleExpand(entry);
        } else if (entry.parentKey !== null) {
          event.preventDefault();
          focusNode(entry.parentKey);
        }
        break;
      case 'Home':
        if (focusable.length > 0) {
          event.preventDefault();
          focusNode(focusable[0].key);
        }
        break;
      case 'End':
        if (focusable.length > 0) {
          event.preventDefault();
          focusNode(focusable[focusable.length - 1].key);
        }
        break;
      case 'Enter':
        event.preventDefault();
        onActivate(entry);
        break;
      case ' ':
        // Native-button parity: block the page scroll here; the activation
        // waits for keyup.
        event.preventDefault();
        break;
    }
  };

  const handleKeyUp = (event: React.KeyboardEvent) => {
    if (event.key !== ' ') return;
    const entry = entryFromEvent(event);
    if (entry) onActivate(entry);
  };

  return { activeNodeKey, focusNode, setActiveKey, handleKeyDown, handleKeyUp };
}
