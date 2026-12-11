import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom implements neither scrollIntoView; components call it to keep focused
// tree nodes in view (the WAI-ARIA tree pattern's scroll-into-view rule).
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => undefined;
}

// jsdom also lacks matchMedia (Explore's inspector auto-collapse) and
// ResizeObserver (the plot wrapper's resize handling). Both are only
// observed, never meaningfully exercised here — inert stand-ins.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof globalThis.ResizeObserver;
}

// radix's Select captures the pointer on the trigger and releases it on
// pointerdown; jsdom implements neither. Both are only tracked, never
// meaningfully exercised here — inert stand-ins (the pointerType-driven
// open path proceeds untouched).
if (typeof Element.prototype.hasPointerCapture !== 'function') {
  Element.prototype.hasPointerCapture = () => false;
}
if (typeof Element.prototype.setPointerCapture !== 'function') {
  Element.prototype.setPointerCapture = () => undefined;
}
if (typeof Element.prototype.releasePointerCapture !== 'function') {
  Element.prototype.releasePointerCapture = () => undefined;
}

// Unmount between tests so state can't leak across them.
afterEach(() => {
  cleanup();
});
