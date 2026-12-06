import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom implements neither scrollIntoView; components call it to keep focused
// tree nodes in view (the WAI-ARIA tree pattern's scroll-into-view rule).
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => undefined;
}

// jsdom also lacks matchMedia (Explore's inspector auto-collapse) and
// ResizeObserver (the dygraphs wrapper's resize handling). Both are only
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

// Unmount between tests so state can't leak across them.
afterEach(() => {
  cleanup();
});
