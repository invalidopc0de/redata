import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom implements neither scrollIntoView; components call it to keep focused
// tree nodes in view (the WAI-ARIA tree pattern's scroll-into-view rule).
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => undefined;
}

// Unmount between tests so state can't leak across them.
afterEach(() => {
  cleanup();
});
