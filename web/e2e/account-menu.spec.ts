import { test, expect, type Page } from '@playwright/test';
import { COPILOT, expectNoViolations } from './helpers';

// The account menu: the nav's identity chip (the kit's UserMenu — avatar,
// display name, caret) opening a dropdown that holds the identity label,
// the settings route, and sign-out — the token surface moved to the
// settings page. These pins cover the chip and menu (open, big enough to
// hit), the settings page it navigates to, and sign-out from inside the
// menu reaching the wall. The menu and the settings page are both
// axe-clean.

/** An explicitly anonymous context: the config-level storageState would
 * otherwise hand these the pilot session. */
const ANONYMOUS = { cookies: [], origins: [] };

/** The chip trigger. Its accessible name is computed from the content —
 * the display identity plus the kit's sr-only menu context — and the
 * identity itself depends on the session's claims (name, else email,
 * else subject), so the query pins the suffix, not the name. */
function chip(page: Page) {
  return page.getByRole('button', { name: /Account menu$/ });
}

test.describe('account menu', () => {
  test('the identity chip opens the menu with settings and sign out', async ({
    page,
  }) => {
    await page.goto('/');
    const trigger = chip(page);
    await expect(trigger).toBeVisible();

    // Big enough to hit: the kit chip is 30px tall and carries the
    // identity text beside the avatar, clearing the WCAG 2.2 AA 24px
    // minimum with room.
    const box = await trigger.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(24);
    expect(box!.height).toBeGreaterThan(24);

    await trigger.click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(
      menu.getByRole('menuitem', { name: 'Settings' }),
    ).toBeVisible();
    await expect(
      menu.getByRole('menuitem', { name: 'Sign out' }),
    ).toBeVisible();

    await expectNoViolations(page, 'account menu open');
  });

  test('the menu reaches the settings page', async ({ page }) => {
    await page.goto('/');
    await chip(page).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();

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
    await expect(chip(page)).toBeVisible();

    // Sign out from inside the menu: a full navigation the server turns
    // into a session revocation landing on the login page.
    await chip(page).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);

    // The wall stands again: the revoked session gets the redirect.
    await page.goto('/explore');
    await expect(page).toHaveURL(/\/login\?target=%2Fexplore/);

    await context.close();
  });
});
