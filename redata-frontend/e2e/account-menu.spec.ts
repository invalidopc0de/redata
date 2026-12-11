import { test, expect } from '@playwright/test';
import { COPILOT, expectNoViolations } from './helpers';

// The account menu (the settings round): the nav's identity dropdown, opened
// from the user icon. It holds the route into user settings and sign-out —
// the token surface moved to the settings page. These pins cover the menu
// itself (open from the icon, big enough to hit), the settings page it
// navigates to, and sign-out from inside the menu reaching the wall. The
// menu and the settings page are both axe-clean.

/** An explicitly anonymous context: the config-level storageState would
 * otherwise hand these the pilot session. */
const ANONYMOUS = { cookies: [], origins: [] };

test.describe('account menu', () => {
  test('the user icon opens the menu with settings and sign out', async ({
    page,
  }) => {
    await page.goto('/');
    const icon = page.getByRole('button', { name: 'Account' });
    await expect(icon).toBeVisible();

    // Big enough to hit: the hit target is deliberately bigger than the
    // old icon — it clears the WCAG 2.2 AA 24px minimum with room (the
    // icon is icon-lg, 32px).
    const box = await icon.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(24);
    expect(box!.height).toBeGreaterThan(24);

    await icon.click();
    const menu = page.getByRole('dialog', { name: 'Account menu' });
    await expect(menu).toBeVisible();
    await expect(
      menu.getByRole('link', { name: 'Settings' }),
    ).toBeVisible();
    await expect(
      menu.getByRole('link', { name: 'Sign out' }),
    ).toBeVisible();

    await expectNoViolations(page, 'account menu open');
  });

  test('the menu reaches the settings page', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('link', { name: 'Settings' }).click();

    await expect(page).toHaveURL(/\/settings$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'User Settings' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'API tokens' }),
    ).toBeVisible();

    await expectNoViolations(page, 'settings page');
  });

  test('sign out inside the menu reaches the wall', async ({ browser }) => {
    // A dedicated context: signing out must not kill the suite's shared
    // pilot session — the same independence the logout pin keeps.
    const context = await browser.newContext({ storageState: ANONYMOUS });
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.fill('#username', COPILOT.username);
    await page.fill('#password', COPILOT.password);
    await page.click('#kc-login');
    await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();

    // Sign out from inside the menu: a full navigation the server turns
    // into a session revocation landing on the login page.
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('link', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);

    // The wall stands again: the revoked session gets the redirect.
    await page.goto('/explore');
    await expect(page).toHaveURL(/\/login\?target=%2Fexplore/);

    await context.close();
  });
});
