import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// Unit/component tests — a COMPLEMENT to the Playwright e2e contract, not a
// replacement: jsdom exercises interaction logic and pure functions at
// millisecond granularity. Anything layout- or browser-behavior-dependent
// (flex floors, hit-testing, transitions, canvas rendering) stays in e2e —
// jsdom has no layout engine, so those classes of bug are invisible here.
export default defineConfig({
  plugins: [react()],
  resolve: {
    // Same alias as the app build (tsconfig + vite.config).
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/setupTests.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
