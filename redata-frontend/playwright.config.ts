import { defineConfig, devices } from '@playwright/test';

// E2E tests drive a *running* reData instance — the Go server serves the UI
// and the API together, so one process is all that's needed. Start one
// first (see docs/site/docs/development.md), then:
//
//   REDATA_E2E_BASE_URL=http://localhost:18090 bun run test:e2e
//
// The default matches the server's standard port.
const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

export default defineConfig({
  testDir: './e2e',
  // Tests share one development database; keep them serial and give each
  // test uniquely-named runs so they stay independent.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    // Deterministic rendering: collapse transitions/animations (index.css
    // honors prefers-reduced-motion). Without this, axe can sample the
    // dialog mid-entry-transition and flag semi-transparent composites as
    // contrast violations.
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
