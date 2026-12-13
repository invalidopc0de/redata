/**
 * Accessibility bridge for native form validation.
 *
 * Based on the Modern Web Guidance guides "accessible-error-announcement"
 * and "required-field-feedback": native `:user-invalid` is visual-only, so
 * this syncs `aria-invalid` with it, starts every field at
 * `aria-invalid="false"` (Firefox/Safari expose empty required fields as
 * invalid from page load), and announces a field error that appears on
 * blur through a single polite live region for the page.
 *
 * Simplification vs. the reference script: this app uses native constraint
 * validation (`required`) with the browser's own bubble as the visible
 * error text, so there are no custom error elements to link through
 * `data-error`/`aria-describedby`. A failed submit is not announced here:
 * the browser moves focus to the first invalid field, which reads its
 * error.
 */

let initialized = false;

type FieldElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const FIELD_SELECTOR = 'input, select, textarea';

export function initUserInvalidA11y(): void {
  if (initialized || typeof document === 'undefined' || !document.body) {
    return;
  }
  initialized = true;

  const isField = (node: unknown): node is FieldElement =>
    node instanceof HTMLInputElement ||
    node instanceof HTMLSelectElement ||
    node instanceof HTMLTextAreaElement;

  const markClean = (node: Element) => {
    if (!node.hasAttribute('aria-invalid')) {
      node.setAttribute('aria-invalid', 'false');
    }
  };

  // One polite live region for the whole page (per guidance: never make each
  // message its own live region — shown-not-changed regions announce
  // unreliably).
  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite');
  announcer.className = 'visually-hidden';
  document.body.append(announcer);

  let announceTimer: number | undefined;
  let announcedEl: FieldElement | null = null;

  const labelFor = (el: FieldElement): string => {
    const labels = el.labels;
    return labels && labels.length > 0
      ? (labels[0].textContent ?? '').trim()
      : '';
  };

  const messageFor = (el: FieldElement): string => {
    const v = el.validity;
    if (v.valueMissing) return 'This field is required.';
    if (v.typeMismatch) return 'Please enter a valid value.';
    if (
      v.patternMismatch ||
      v.tooShort ||
      v.tooLong ||
      v.rangeUnderflow ||
      v.rangeOverflow ||
      v.stepMismatch
    ) {
      return 'Please check this value.';
    }
    return 'This field is invalid.';
  };

  const sync = (el: EventTarget | null, announce: boolean): void => {
    if (!isField(el)) return;

    if (el.matches(':user-invalid')) {
      el.setAttribute('aria-invalid', 'true');
      if (!announce) return;

      const label = labelFor(el);
      const message = messageFor(el);
      window.clearTimeout(announceTimer);
      announcer.textContent = '';
      announcedEl = el;
      // Delay so the screen reader finishes announcing the field that just
      // lost focus.
      announceTimer = window.setTimeout(() => {
        announcer.textContent = label ? `${label}: ${message}` : message;
      }, 500);
      return;
    }

    if (el.hasAttribute('aria-invalid')) {
      el.setAttribute('aria-invalid', 'false');
    }
    if (el === announcedEl) {
      window.clearTimeout(announceTimer);
      announcer.textContent = '';
      announcedEl = null;
    }
  };

  document.addEventListener('blur', (e) => sync(e.target, true), true);
  document.addEventListener('change', (e) => sync(e.target, true), true);
  document.addEventListener('input', (e) => sync(e.target, false));
  // A failed submit fires 'invalid' on each failing field; the browser moves
  // focus to the first invalid field, so its error gets announced by focus —
  // don't announce twice.
  document.addEventListener('invalid', (e) => sync(e.target, false), true);

  // Fields exist at load (mark them all) and are mounted later by React
  // (dialogs) — observe additions.
  const markAll = (root: Element | Document) => {
    root.querySelectorAll(FIELD_SELECTOR).forEach(markClean);
  };
  markAll(document);
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(FIELD_SELECTOR)) markClean(node);
        markAll(node);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}
