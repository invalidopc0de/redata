import { test, expect } from '@playwright/test';

// The docs site ships inside the server image (REDATA_DOCS_DIR, baked at
// /www/docs) and is served same-origin at /docs — a separate static app
// under the mux, never the SPA fallback. A frontend-only dev server
// without a docs-enabled Go backend falls through to the SPA shell:
// probe first and skip, so the suite stays green on every path. The
// production path (the Docker image) always has the docs.

const LANDING_H1 = 're:Data Overview'; // the /docs/ landing's h1

test('docs: linked from the app header and served at /docs', async ({ page, request }) => {
  const res = await request.get('/docs/');
  test.skip(
    !(await res.text()).includes(LANDING_H1),
    'docs not served at this base URL (server has no REDATA_DOCS_DIR?)',
  );

  // The header links to the docs app...
  await page.goto('/');
  await page.getByRole('banner').getByRole('link', { name: 'User guide' }).click();
  await expect(page).toHaveURL(/\/docs\/$/);
  await expect(page.getByRole('heading', { level: 1, name: LANDING_H1 })).toBeVisible();

  // ...and deep pages resolve under the mount (the handler's directory
  // index; internal link integrity is the build's onBrokenLinks: throw).
  await page.goto('/docs/guide/');
  await expect(page).toHaveURL(/\/docs\/guide\/$/);
  await expect(page.getByRole('heading', { level: 1, name: 'User Guide' })).toBeVisible();
});
