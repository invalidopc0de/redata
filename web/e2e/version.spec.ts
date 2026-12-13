import { test, expect } from '@playwright/test';

// REQ-ops.version: the authenticated version endpoint — the running
// build's identity (version, commit, branch, builtAt, dirty) for the UI,
// the gates, and support. The docker-baked image stamps at build; this
// suite runs against that image, so the commit and branch must be the
// real ones. Anonymous callers hit the wall's 401 like the rest of /api/.

const ANONYMOUS = { cookies: [], origins: [] };

test.describe('version endpoint', () => {
  test('an authenticated caller gets the running build', async ({ page }) => {
    const res = await page.request.get('/api/v1/version');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('application/json');

    const body = (await res.json()) as {
      version: string;
      commit: string;
      branch: string;
      builtAt: string;
      dirty: boolean;
    };
    expect(body.version).toBeTruthy();
    expect(body.commit).toMatch(/^[0-9a-f]{7,40}$/);
    expect(body.branch).toBeTruthy();
    expect(typeof body.dirty).toBe('boolean');
  });

  test('an anonymous caller hits the wall', async ({ browser }) => {
    const context = await browser.newContext({ storageState: ANONYMOUS });
    const res = await context.request.get('/api/v1/version');
    expect(res.status()).toBe(401);
    await context.close();
  });
});
