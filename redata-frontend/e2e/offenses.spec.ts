import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from '@playwright/test';
import {
  AUTH_STATE,
  createRun,
  deleteRunById,
  expectNoViolations,
  gql,
  uniqueName,
  uploadAndWaitComplete,
  watchConsoleErrors,
} from './helpers';

// The offense-anchors round (reviews amendment A2 + addendum): the
// board's check rows carry their offense anchors — collapsed rows the
// raw total as a count chip, the expanded row one chip per merged span
// with a show-all toggle past eight — and each chip jumps to Explore
// with the additive params (?run=&chan=&from=&to=&check=) that plot the
// channel as a row and set the window to the anchor, the offending
// instants marked in the lane. The anonymous wall covers the jump's
// params, and axe runs with the chips open.
//
// The fixture builds its own run through the API (D12: no pyreviewer
// dependency in the suite): the telemetry fixture's channels (thrust,
// ego at 1 Hz over 2026-12-01T00:00:00Z–00:09:59Z) give the jump real
// instants to land on, and a review with two offending checks — one
// carrying twelve lone points (past the eight-chip show-all threshold),
// one a ten-second span whose window pins the first axis label.

test.describe.configure({ timeout: 180_000 });

/** An explicitly anonymous context: the config-level storageState would
 * otherwise hand these the pilot session. */
const ANONYMOUS = { cookies: [], origins: [] };

/** The fixture's data window (the committed telemetry parquet): the
 * anchors land inside it so the jump's window carries real samples. */
const DAY = '2026-12-01T00';

async function recordOffenseCheck(
  api: APIRequestContext,
  reviewId: string,
  verification: string,
  check: string,
  severity: string,
  message: string,
  offenses: { channel: string; from: string; to: string | null }[],
): Promise<void> {
  await gql(
    api,
    'mutation($input: RecordCheckResultInput!) { recordCheckResult(input: $input) { recordedAt } }',
    {
      input: {
        reviewId,
        verification,
        check,
        status: 'FAIL',
        severity,
        message,
        offenses,
      },
    },
  );
}

test.describe('offense chips and the Explore jump', () => {
  let run: { id: string; name: string };
  let reviewId: string;

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL: process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080',
      storageState: AUTH_STATE,
    });
    try {
      const name = uniqueName('e2e offenses');
      const id = await createRun(api, name);
      await uploadAndWaitComplete(api, id);
      run = { id, name };

      const data = await gql<{ createReview: { id: string } }>(
        api,
        'mutation($input: CreateReviewInput!) { createReview(input: $input) { id } }',
        { input: { runId: id, name: 'offense review' } },
      );
      reviewId = data.createReview.id;

      // Twelve lone points, 20 s apart — past the 5-second merge gap, so
      // each stays its own chip: twelve chips, past the eight-chip
      // show-all threshold.
      const points = Array.from({ length: 12 }, (_, i) => ({
        channel: 'thrust',
        from: `${DAY}:${String(1 + Math.floor(i / 3)).padStart(2, '0')}:${String((i % 3) * 20).padStart(2, '0')}.000000Z`,
        to: null,
      }));
      await recordOffenseCheck(
        api,
        reviewId,
        'structural',
        'thrust-ceiling',
        'ERROR',
        'Checked that thrust never exceeded 120.0 across 600 samples — ' +
          '12 samples exceeded',
        points,
      );

      // One ten-second span: the jump lands the window exactly on it,
      // pinning the first axis label at the span's start.
      await recordOffenseCheck(
        api,
        reviewId,
        'propellant',
        'ego-ceiling',
        'WARNING',
        'Checked that ego never exceeded 5.0 across 600 samples — one ' +
          'excursion',
        [
          {
            channel: 'ego',
            from: `${DAY}:06:00.000000Z`,
            to: `${DAY}:06:10.000000Z`,
          },
        ],
      );
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL: process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080',
      storageState: AUTH_STATE,
    });
    try {
      if (run) await deleteRunById(api, run.id);
    } finally {
      await api.dispose();
    }
  });

  /** The board at the fixture review, with both verifications' check
   * rows in reach (the first failing verification opens by default). */
  async function gotoBoard(page: Page) {
    await page.goto(`/reviews?review=${reviewId}`);
    await expect(
      page.getByRole('button', { name: /thrust-ceiling/ }),
    ).toBeVisible();
  }

  test('the collapsed row carries the raw total; the expanded row lists chips with the show-all toggle', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoBoard(page);

    const row = page.getByRole('button', { name: /thrust-ceiling/ });
    // The collapsed count chip is the RAW stored total (A2 addendum).
    await expect(row).toContainText('12 offenses');

    await row.click();
    const chips = page.getByRole('button', { name: /^00:0/ });
    await expect(chips).toHaveCount(8);
    const toggle = page.getByRole('button', { name: 'show all (12)' });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(chips).toHaveCount(12);
    await expect(
      page.getByRole('button', { name: 'show fewer' }),
    ).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });

  test('a chip jumps to Explore: the channel lands as a row at the anchor window, marked, with provenance', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoBoard(page);

    // The propellant section folds by default (the first failing
    // verification wins the default expansion): open it, then the check.
    await page.getByRole('button', { name: /propellant/ }).click();
    await page.getByRole('button', { name: /ego-ceiling/ }).click();
    await page
      .getByRole('button', { name: /00:06:00 → 00:06:10/ })
      .click();

    // The additive params: the stored anchors verbatim, the check for
    // the provenance line.
    await expect(page).toHaveURL(
      new RegExp(
        `run=${run.id}&chan=ego&from=2026-12-01T00%3A06%3A00\\.000000Z&to=2026-12-01T00%3A06%3A10\\.000000Z&check=ego-ceiling`,
      ),
    );

    // The jumped channel lands as its own row…
    const row = page
      .locator('[data-row-id]')
      .filter({ hasText: 'ego' })
      .first();
    await expect(row).toBeVisible();

    // …at the anchor's window: the shared axis pins the range's ends,
    // so its first label is the span's start on the second scale.
    const labels = page.locator('[data-testid="stack-time-axis"] span');
    await expect(labels.first()).toHaveText('00:06:00', { timeout: 15_000 });

    // The offending instant stays marked in the lane (the span as a
    // band over the row's plot).
    await expect(row.locator('[data-offense-layer] > div').first()).toBeVisible();

    // The provenance line records where the jump came from; dismissing
    // it clears it (the dismissal is session-scoped).
    const provenance = page
      .locator('span')
      .filter({ hasText: 'jumped from review check' });
    await expect(provenance).toBeVisible();
    await page
      .getByRole('button', { name: 'Dismiss jump provenance' })
      .click();
    await expect(provenance).toHaveCount(0);
    expect(consoleErrors).toEqual([]);
  });

  test('anonymous navigation with the jump params hits the wall', async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: ANONYMOUS });
    const page = await context.newPage();

    await page.goto(
      `/explore?run=${run.id}&chan=ego&from=2026-12-01T00%3A06%3A00.000000Z&to=2026-12-01T00%3A06%3A10.000000Z&check=ego-ceiling`,
    );
    await expect(page).toHaveURL(/\/login\?target=%2Fexplore%3F/);

    const res = await context.request.post('/query', {
      data: { query: '{ runningReviews { id } }' },
    });
    expect(res.status()).toBe(401);

    await context.close();
  });

  test('the board with the chips open passes axe WCAG 2.x AA', async ({
    page,
  }) => {
    await gotoBoard(page);
    await page.getByRole('button', { name: /thrust-ceiling/ }).click();
    await expect(
      page.getByRole('button', { name: 'show all (12)' }),
    ).toBeVisible();
    await expectNoViolations(page, 'board with offense chips');
  });
});
