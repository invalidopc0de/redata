import { useEffect } from 'react';

/**
 * Marks the app root `inert` while a modal dialog is open.
 *
 * Modal dialogs (shadcn/Radix) portal to <body>, so the dialog itself stays
 * interactive; the page behind becomes non-interactive, untabbable, and
 * hidden from assistive tech — matching native <dialog> modal semantics.
 * It also keeps automated audits from evaluating the intentionally
 * de-emphasized background content (contrast against the backdrop).
 */
export function useInertBackground(active: boolean): void {
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root || !active) return;
    root.setAttribute('inert', '');
    return () => root.removeAttribute('inert');
  }, [active]);
}
