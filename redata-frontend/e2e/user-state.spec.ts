import { test, expect } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { AUTH_STATE, COPILOT, gql } from './helpers';

// Per-user state (auth design: "Per-user state"): the favorites, saved
// views, and hidden presets ride one server bundle per user. The pins:
// two users' bundles never cross, a user's bundle survives a fresh
// browser context (the server row, not the browser, carries it), and a
// pre-cutover localStorage payload changes nothing (the fresh start —
// the old keys are never read).
//
// The dev DB is shared across suite runs: every pin restores the pilot's
// bundle afterwards (and copilot's, where it writes).

const ANONYMOUS = { cookies: [], origins: [] };
const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

type StateShape = {
  favorites: string[];
  views: { name: string; params: string }[];
  hiddenPresets: string[];
};

const EMPTY: StateShape = { favorites: [], views: [], hiddenPresets: [] };

const STATE_Q = '{ state { favorites views { name params } hiddenPresets } }';
const PUT_MUT = `mutation($input: StateInput!) {
  putState(input: $input) { favorites }
}`;

async function readState(
  request: APIRequestContext,
): Promise<StateShape> {
  const data = await gql<{ state: StateShape }>(request, STATE_Q);
  return data.state;
}

async function writeState(
  request: APIRequestContext,
  state: StateShape,
): Promise<void> {
  await gql(request, PUT_MUT, { input: state });
}

test.describe('per-user state', () => {
  test("two users' state is isolated", async ({
    request,
    browser,
    playwright,
  }) => {
    const pilotBefore = await readState(request);
    const systems = await gql<{ systems: { id: string }[] }>(
      request,
      '{ systems { id } }',
    );
    const target = systems.systems[0].id;

    // Copilot signs in through the real IdP form — an explicitly
    // anonymous context, because the config-level storageState would
    // hand it the pilot session.
    const ctx = await browser.newContext({ storageState: ANONYMOUS });
    const page = await ctx.newPage();
    await page.goto('/login');
    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.fill('#username', COPILOT.username);
    await page.fill('#password', COPILOT.password);
    await page.click('#kc-login');
    await expect(
      page.getByRole('button', { name: 'Account' }),
    ).toBeVisible();
    const copilotApi = await playwright.request.newContext({
      baseURL,
      storageState: await ctx.storageState(),
    });

    const copilotBefore = await readState(copilotApi);
    try {
      // Both bundles start from a known-empty state, so the isolation
      // assertions do not depend on leftovers from a prior run.
      await writeState(request, EMPTY);
      await writeState(copilotApi, EMPTY);

      // The pilot writes a favorite.
      await writeState(request, { ...EMPTY, favorites: [target] });
      expect((await readState(request)).favorites).toEqual([target]);

      // Copilot reads an empty bundle — the pilot's favorite never
      // crosses — and copilot's own write leaves the pilot's untouched.
      expect((await readState(copilotApi)).favorites).toEqual([]);
      await writeState(copilotApi, {
        ...EMPTY,
        favorites: ['copilot-only'],
      });
      expect((await readState(request)).favorites).toEqual([target]);
      expect((await readState(copilotApi)).favorites).toEqual([
        'copilot-only',
      ]);
    } finally {
      await writeState(request, pilotBefore);
      await writeState(copilotApi, copilotBefore);
      await copilotApi.dispose();
      await ctx.close();
    }
  });

  test('state survives a fresh browser context for the same user', async ({
    page,
    browser,
    request,
  }) => {
    const pilotBefore = await readState(request);
    const systems = await gql<{ systems: { id: string; name: string }[] }>(
      request,
      '{ systems { id name } }',
    );
    const target = systems.systems[0];

    try {
      // A known-empty bundle: the star is the only favorite, whatever a
      // prior run may have left behind.
      await writeState(request, EMPTY);

      // Star the system through the UI; the write is optimistic, so wait
      // for it to land before a fresh context reads the bundle.
      await page.goto('/');
      const star = page.getByRole('button', {
        name: `Favorite ${target.name}`,
      });
      await expect(star.first()).toBeVisible();
      const landed = page.waitForResponse(
        (res) =>
          res.url().includes('/query') &&
          (res.request().postData() ?? '').includes('putState'),
      );
      await star.first().click();
      await landed;

      // A fresh context with the same session: no localStorage, no
      // in-memory state — the favorite comes from the server row.
      const fresh = await browser.newContext({ storageState: AUTH_STATE });
      const freshPage = await fresh.newPage();
      await freshPage.goto('/');
      await expect(
        freshPage.getByRole('treeitem', { name: 'Favorites' }),
      ).toBeVisible();
      await expect(
        freshPage
          .getByRole('button', { name: `Unfavorite ${target.name}` })
          .first(),
      ).toBeVisible();
      await fresh.close();
    } finally {
      await writeState(request, pilotBefore);
    }
  });

  test('a pre-cutover localStorage payload changes nothing', async ({
    browser,
    request,
  }) => {
    // A sentinel view on the server bundle: its chip rendering proves
    // the state query resolved, so the absence assertions below are
    // meaningful (a vacuous "not there yet" would pass either way).
    await writeState(request, {
      ...EMPTY,
      views: [{ name: 'sentinel view', params: 'q=sentinel' }],
    });
    const systems = await gql<{ systems: { id: string; name: string }[] }>(
      request,
      '{ systems { id name } }',
    );

    try {
      // Plant the old keys before the app's scripts run — a context that
      // still read them would show the planted favorite, hide the
      // planted preset, and render the planted view chip.
      const ctx = await browser.newContext({ storageState: AUTH_STATE });
      await ctx.addInitScript(
        (planted: [string, string][]) => {
          for (const [key, value] of planted) {
            window.localStorage.setItem(key, value);
          }
        },
        [
          [
            'redata.favoriteSystems.v1',
            JSON.stringify([systems.systems[0].id]),
          ],
          [
            'redata.savedViews.v1',
            JSON.stringify([{ name: 'planted view', params: 'q=planted' }]),
          ],
          ['redata.hiddenPresets.v1', JSON.stringify(['Vehicle V42'])],
        ] as [string, string][],
      );
      const page = await ctx.newPage();
      await page.goto('/');

      // The state query resolved (the server's view renders) and the
      // tree rendered (a treeitem shows) — now the absences count.
      await expect(
        page.getByRole('button', { name: 'sentinel view', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('treeitem').first()).toBeVisible();

      // The planted payload changed nothing.
      await expect(
        page.getByRole('button', { name: 'planted view', exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('treeitem', { name: 'Favorites' }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Vehicle V42', exact: true }),
      ).toBeVisible();

      await ctx.close();
    } finally {
      // The bundle resets to empty — the next run's journeys start from
      // a known state (the favorites journey asserts no Favorites
      // section while nothing is favorited).
      await writeState(request, EMPTY);
    }
  });
});
