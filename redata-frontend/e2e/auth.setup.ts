import { test as setup, expect } from '@playwright/test';
import { AUTH_STATE, PILOT } from './helpers';

// One Keycloak login for the whole suite (auth design's e2e fixture): sign
// in as pilot through the REAL IdP form — the login journey is part of what
// the suite exercises — and write the resulting session cookie (and the
// IdP's SSO cookie) to storageState. Every browser and request context the
// chromium project creates starts authenticated with it.
//
// The credentials are the realm's seeded dev user (deploy/keycloak/realm.json).
setup('sign in as pilot', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Sign in' }).click();

  // The IdP's login form (Keycloak): the browser left reData at the public
  // issuer's origin — fill and submit.
  await page.fill('#username', PILOT.username);
  await page.fill('#password', PILOT.password);
  await page.click('#kc-login');

  // Back at reData, signed in: the nav's account control only renders for
  // an authenticated session.
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();

  await page.context().storageState({ path: AUTH_STATE });
});
