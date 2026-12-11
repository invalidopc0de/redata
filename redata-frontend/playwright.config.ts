import { defineConfig, devices } from '@playwright/test';
import { AUTH_STATE } from './e2e/helpers';

// E2E tests drive a *running* reData instance — the Go server serves the UI
// and the API together, so one process is all that's needed. Start one
// first (see docs/site/docs/development.md), then:
//
//   REDATA_E2E_BASE_URL=http://localhost:18090 bun run test:e2e
//
// The default matches the server's standard port.
//
// The suite runs behind the login wall (auth design): the setup project
// signs in once as pilot through the real Keycloak form and writes the
// session to storageState; every browser and request context the chromium
// project creates starts authenticated with it. The wall's anonymous side
// is pinned by auth.spec.ts, which uses explicit empty states.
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
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
    },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], storageState: AUTH_STATE },
      dependencies: ['setup'],
    },
  ],
});
