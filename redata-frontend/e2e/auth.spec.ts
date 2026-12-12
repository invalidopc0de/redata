import { test, expect } from '@playwright/test';
import { COPILOT } from './helpers';

// The wall (auth design: "Sessions and the wall"). The suite's other specs
// run authenticated (the setup project's storageState rides into every
// context they create); these pins run the anonymous side — and the
// sign-out side — with explicit empty states, because the config-level
// storageState would otherwise ride into those contexts too.

/** An explicitly anonymous context: the config-level storageState would
 * otherwise hand these the pilot session. */
const ANONYMOUS = { cookies: [], origins: [] };

test.describe('login wall', () => {
  test('anonymous UI navigation hits the wall; the API answers 401', async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: ANONYMOUS });
    const page = await context.newPage();

    // A page navigation is parked at the login landing, remembering the
    // target it was headed for.
    await page.goto('/explore');
    await expect(page).toHaveURL(/\/login\?target=%2Fexplore/);
    await expect(
      page.getByRole('link', { name: 'Sign in' }),
    ).toBeVisible();

    // The settings route sits behind the wall like every app route: an
    // anonymous navigation is parked at the login landing too (the page
    // inherits the wall — it re-implements no guard of its own).
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login\?target=%2Fsettings/);

    // An API call gets 401 — never a redirect (a client can't follow one).
    const res = await context.request.post('/query', {
      data: { query: '{ runs { id } }' },
    });
    expect(res.status()).toBe(401);

    await context.close();
  });

  test('the sign-in round trip returns to the target', async ({ browser }) => {
    const context = await browser.newContext({ storageState: ANONYMOUS });
    const page = await context.newPage();

    await page.goto('/explore');
    await expect(page).toHaveURL(/\/login\?target=%2Fexplore/);

    // The handoff starts the OIDC round trip; the IdP's form signs in a
    // second user (the realm's other seeded dev account).
    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.fill('#username', COPILOT.username);
    await page.fill('#password', COPILOT.password);
    await page.click('#kc-login');

    // The callback lands on the remembered target, session established.
    await expect(page).toHaveURL(/\/explore$/);
    await expect(
      page.getByRole('button', { name: 'Account' }),
    ).toBeVisible();

    await context.close();
  });

  test('logout revokes the session; other sessions stay independent', async ({
    browser,
    page,
  }) => {
    // A dedicated context signs in fresh — the suite's shared pilot session
    // must survive this test; that independence is half the pin.
    const context = await browser.newContext({ storageState: ANONYMOUS });
    const authed = await context.newPage();
    await authed.goto('/login');
    await authed.getByRole('link', { name: 'Sign in' }).click();
    await authed.fill('#username', COPILOT.username);
    await authed.fill('#password', COPILOT.password);
    await authed.click('#kc-login');
    await expect(
      authed.getByRole('button', { name: 'Account' }),
    ).toBeVisible();

    // Logout: the server revokes the session and lands on the login page.
    await authed.goto('/auth/logout');
    await expect(authed).toHaveURL(/\/login$/);

    // Revoked: the wall stands again, for pages and API alike.
    await authed.goto('/explore');
    await expect(authed).toHaveURL(/\/login\?target=%2Fexplore/);
    const res = await context.request.post('/query', {
      data: { query: '{ runs { id } }' },
    });
    expect(res.status()).toBe(401);

    await context.close();

    // The shared session never touched this context — it still walks
    // through the wall.
    await page.goto('/explore');
    await expect(page).toHaveURL(/\/explore$/);
  });
});
