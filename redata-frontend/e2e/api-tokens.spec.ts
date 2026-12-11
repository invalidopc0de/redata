import { expect, test, type Page } from '@playwright/test';
import { uniqueName } from './helpers';

// The API-token pins (auth design: "API tokens"). The suite runs
// authenticated (the setup project's storageState rides into every
// context); the bearer pins build explicitly cookie-less contexts, since
// the config-level storageState would otherwise hand them the pilot
// session. Tokens are per-test (uniqueName) and revoked at the end of
// each test that issues one — a leaked token would outlive the suite.

/** An explicitly anonymous context: the config-level storageState would
 * otherwise hand these the pilot session. */
const ANONYMOUS = { cookies: [], origins: [] };

const ISSUE_TOKEN = `mutation($name: String!) {
  issueApiToken(name: $name) { token { id name createdAt } plaintext }
}`;
const REVOKE_TOKEN = `mutation($id: ID!) { revokeApiToken(id: $id) }`;
const LIST_TOKENS = `query { apiTokens { id name createdAt } }`;

/** Issue a token through the page's session; returns its id + plaintext. */
async function issueToken(
  page: Page,
  name: string,
): Promise<{ id: string; plaintext: string }> {
  const res = await page.request.post('/query', {
    data: { query: ISSUE_TOKEN, variables: { name } },
  });
  expect(res.ok(), `issue failed: ${res.status()} ${await res.text()}`).toBeTruthy();
  const body = (await res.json()) as {
    errors?: { message: string }[];
    data?: {
      issueApiToken: { token: { id: string }; plaintext: string };
    };
  };
  if (body.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(body.errors)}`);
  }
  return {
    id: body.data!.issueApiToken.token.id,
    plaintext: body.data!.issueApiToken.plaintext,
  };
}

test.describe('API tokens', () => {
  test('issue shows the plaintext once and no later read returns it', async ({
    page,
  }) => {
    const name = uniqueName('e2e token once');
    const { id, plaintext } = await issueToken(page, name);
    expect(plaintext.length).toBeGreaterThan(20);

    // The metadata read carries the token — and nowhere the plaintext:
    // the store keeps only the sha256, so no query can return it.
    const list = await page.request.post('/query', {
      data: { query: LIST_TOKENS },
    });
    const listBody = JSON.stringify(await list.json());
    expect(listBody).toContain(name);
    expect(listBody).not.toContain(plaintext);

    // Cleanup: the token dies with the test.
    await page.request.post('/query', {
      data: { query: REVOKE_TOKEN, variables: { id } },
    });
  });

  test('a revoked token 401s', async ({ page, browser }) => {
    const name = uniqueName('e2e token revoked');
    const { id, plaintext } = await issueToken(page, name);

    // Revoke through the session, then present the (now dead) token from
    // a cookie-less context: the wall's bearer path answers 401 — the
    // same shape anonymous gets.
    const revoke = await page.request.post('/query', {
      data: { query: REVOKE_TOKEN, variables: { id } },
    });
    expect(revoke.ok()).toBeTruthy();

    const ctx = await browser.newContext({
      storageState: ANONYMOUS,
      extraHTTPHeaders: { Authorization: `Bearer ${plaintext}` },
    });
    try {
      const res = await ctx.request.post('/query', {
        data: { query: '{ runs { id } }' },
      });
      expect(res.status()).toBe(401);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toBe('unauthenticated');
    } finally {
      await ctx.close();
    }
  });

  test('a bearer token works in a fresh context with no cookies', async ({
    page,
    browser,
  }) => {
    const name = uniqueName('e2e token bearer');
    const { id, plaintext } = await issueToken(page, name);

    // The headless path the python client and the demo scripts ride: a
    // context with NO cookies and nothing but the bearer header walks
    // through the wall — API and page alike.
    const ctx = await browser.newContext({
      storageState: ANONYMOUS,
      extraHTTPHeaders: { Authorization: `Bearer ${plaintext}` },
    });
    try {
      const res = await ctx.request.post('/query', {
        data: { query: '{ runs { id } }' },
      });
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { data?: { runs?: unknown[] } };
      expect(Array.isArray(body.data?.runs)).toBe(true);

      // A page navigation rides the same credential: no wall redirect.
      const anon = await ctx.newPage();
      await anon.goto('/explore');
      await expect(anon).toHaveURL(/\/explore$/);
    } finally {
      // Cleanup: the token dies with the test.
      await page.request.post('/query', {
        data: { query: REVOKE_TOKEN, variables: { id } },
      });
      await ctx.close();
    }
  });

  test('the account menu issues and revokes', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(
      page.getByRole('heading', { name: 'API tokens' }),
    ).toBeVisible();

    // Issue: the name goes in, the plaintext comes back ONCE — a
    // dismissible block with a copy affordance (the value itself is
    // server-generated; the pin is that it appears exactly here).
    const name = uniqueName('e2e ui token');
    await page.getByLabel('Name').fill(name);
    await page.getByRole('button', { name: 'Issue' }).click();
    await expect(page.getByText('copy it now')).toBeVisible();
    const plaintext =
      (await page.getByTestId('issued-token').textContent()) ?? '';
    expect(plaintext.length).toBeGreaterThan(20);
    await expect(
      page.getByRole('button', { name: 'Copy the new token' }),
    ).toBeVisible();

    // Dismiss clears the one-time plaintext…
    await page.getByRole('button', { name: 'Dismiss the new token' }).click();
    await expect(page.getByTestId('issued-token')).toHaveCount(0);

    // …and it never comes back: a fresh list render carries the metadata
    // only (the store keeps only the hash).
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(
      page.getByRole('heading', { name: 'API tokens' }),
    ).toBeVisible();
    await expect(page.getByText(plaintext)).toHaveCount(0);
    await expect(page.getByText(name)).toBeVisible();

    // Revoke from the list: the token leaves it.
    await page.getByRole('button', { name: `Revoke ${name}` }).click();
    await expect(page.getByText(name)).toHaveCount(0);
  });
});
