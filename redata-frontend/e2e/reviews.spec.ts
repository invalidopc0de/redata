import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  AUTH_STATE,
  createRun,
  deleteRunById,
  expectNoViolations,
  gql,
  uniqueName,
  watchConsoleErrors,
} from './helpers';

// The reviews slice's journeys (reviews design D4-D6, D11-D12): the
// three-column board (running reviews grouped by run; the selected
// review's derived verifications; the selected verification's checks),
// the deep-linked finished review joining its run's group, the Run info
// section's grouping and deep links, the polling loop (a check recorded
// through the API lands on an open board without a manual refresh), the
// anonymous wall on /reviews, and axe on the three surfaces.
//
// The fixture creates its reviews through GraphQL (D12: no pyreviewer
// dependency in the suite) — one running review whose check rows exercise
// the fail/warning/error/pass aggregate paths, and one finished review
// with a verdict.

test.describe.configure({ timeout: 180_000 });

const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

/** An explicitly anonymous context: the config-level storageState would
 * otherwise hand these the pilot session. */
const ANONYMOUS = { cookies: [], origins: [] };

async function createReviewViaApi(
  api: APIRequestContext,
  runId: string,
  name: string,
  startedAt?: string,
): Promise<string> {
  const input: Record<string, unknown> = { runId, name };
  if (startedAt !== undefined) input.startedAt = startedAt;
  const data = await gql<{ createReview: { id: string } }>(
    api,
    'mutation($input: CreateReviewInput!) { createReview(input: $input) { id } }',
    { input },
  );
  return data.createReview.id;
}

async function recordCheckViaApi(
  api: APIRequestContext,
  reviewId: string,
  verification: string,
  check: string,
  status: string,
  severity: string,
  message: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await gql(
    api,
    'mutation($input: RecordCheckResultInput!) { recordCheckResult(input: $input) { recordedAt } }',
    {
      input: {
        reviewId,
        verification,
        check,
        status,
        severity,
        message,
        details: details === undefined ? null : JSON.stringify(details),
      },
    },
  );
}

async function finishReviewViaApi(
  api: APIRequestContext,
  reviewId: string,
  verdict: string,
): Promise<void> {
  await gql(
    api,
    'mutation($id: ID!, $verdict: ReviewVerdict!) { finishReview(id: $id, verdict: $verdict) { status } }',
    { id: reviewId, verdict },
  );
}

test.describe('reviews board', () => {
  let run: { id: string; name: string };
  let liveReviewId: string;
  let finishedReviewId: string;

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: AUTH_STATE,
    });
    try {
      const name = uniqueName('e2e reviews');
      const id = await createRun(api, name);
      run = { id, name };

      // The running review: four verifications, one per aggregate path
      // (D3) — an error-severity fail, an error status, a warning-severity
      // fail, and a pass. Its started_at is pinned to the past so the
      // fixture's review sorts FIRST among the stack's running reviews
      // (the seeded demo review included): the auto-selection pin below
      // then names a deterministic target regardless of stack state.
      const liveReview = await createReviewViaApi(
        api,
        id,
        'live review',
        '2026-12-10T00:00:00Z',
      );
      liveReviewId = liveReview;
      await recordCheckViaApi(
        api,
        liveReview,
        'structural',
        'thrust-in-range',
        'FAIL',
        'ERROR',
        'Thrust out of band at T+42 s',
        { peak_lbf: 950, band_lbf: [100, 900] },
      );
      await recordCheckViaApi(
        api,
        liveReview,
        'structural',
        'boom-separator',
        'PASS',
        'ERROR',
        'Separation charge nominal',
      );
      await recordCheckViaApi(
        api,
        liveReview,
        'structural',
        'tank-press',
        'FAIL',
        'WARNING',
        'Tank pressure below the soft floor',
      );
      await recordCheckViaApi(
        api,
        liveReview,
        'thermal',
        'skin-temp',
        'ERROR',
        'ERROR',
        'Channel ego.temp not found in the run catalog',
        { channel: 'ego.temp' },
      );
      await recordCheckViaApi(
        api,
        liveReview,
        'thermal',
        'heat-shield',
        'FAIL',
        'WARNING',
        'Bondline margin thin at the windward edge',
      );
      await recordCheckViaApi(
        api,
        liveReview,
        'propellant',
        'ullage-margin',
        'FAIL',
        'WARNING',
        'Ullage margin 3.1% below the 5% floor at MECO',
      );
      await recordCheckViaApi(
        api,
        liveReview,
        'recovery',
        'chute-deploy',
        'PASS',
        'ERROR',
        'Drogue and main deployed within the window',
      );

      // The finished review: one failing check, verdict fail.
      const finishedReview = await createReviewViaApi(api, id, 'finished review');
      finishedReviewId = finishedReview;
      await recordCheckViaApi(
        api,
        finishedReview,
        'final-state',
        'vehicle-state',
        'FAIL',
        'ERROR',
        'Vehicle state at recovery did not match the flight plan',
      );
      await finishReviewViaApi(api, finishedReview, 'FAIL');
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: AUTH_STATE,
    });
    try {
      if (run) await deleteRunById(api, run.id);
    } finally {
      await api.dispose();
    }
  });

  test('column 1 groups running reviews by run and auto-selects the first; finished reviews stay hidden without a deep link', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto('/reviews');
    await expect(
      page.getByRole('heading', { name: 'Reviews', level: 1 }),
    ).toBeVisible();

    // The running review appears under its run's group.
    await expect(page.getByText(run.name)).toBeVisible();
    const live = page.getByRole('button', { name: /live review/ });
    await expect(live).toBeVisible();
    await expect(live).toContainText('running');

    // The board's landing state (US-review.board's AC): with no ?review=
    // in the address, column 1 selects the first running review — the
    // fixture's, whose started_at pins it first regardless of what else
    // runs on the stack — and its verifications render in column 2
    // WITHOUT any click (CR-r1-1's pin: the auto-selection, not a prompt,
    // is the regression signal).
    await expect(live).toHaveAttribute('aria-current', 'true');
    await expect(
      page.getByRole('button', { name: /structural/ }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('button', { name: /recovery/ })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /thrust-in-range/ }),
    ).toBeVisible();
    await expect(page.getByText('Select a review.')).toHaveCount(0);

    // The finished review is NOT on the board without a deep link (D5:
    // it joins the group only when selected).
    await expect(
      page.getByRole('button', { name: /finished review/ }),
    ).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  });

  test('verification selection updates column 3', async ({ page }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/reviews?review=${liveReviewId}`);

    // The review is selected in column 1 and its verifications derived
    // (D2) with the aggregate icons (D3): the first verification
    // (first-recorded) auto-selects and column 3 lists its checks.
    await expect(
      page.getByRole('button', { name: /live review/ }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(
      page.getByRole('button', { name: /structural/ }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(
      page.getByRole('button', { name: /thrust-in-range/ }),
    ).toBeVisible();

    // Selecting another verification swaps column 3.
    await page.getByRole('button', { name: /thermal/ }).click();
    await expect(page.getByRole('button', { name: /thermal/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.getByRole('button', { name: /skin-temp/ })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /thrust-in-range/ }),
    ).toHaveCount(0);

    // And back.
    await page.getByRole('button', { name: /structural/ }).click();
    await expect(
      page.getByRole('button', { name: /thrust-in-range/ }),
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });

  test('a check expands to its message and details, and folds again', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/reviews?review=${liveReviewId}`);

    const toggle = page.getByRole('button', { name: /thrust-in-range/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Thrust out of band at T+42 s')).toBeVisible();
    await expect(page.getByText(/"peak_lbf": 950/)).toBeVisible();

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(
      page.getByText('Thrust out of band at T+42 s'),
    ).toBeHidden();

    expect(consoleErrors).toEqual([]);
  });

  test('a deep-linked finished review joins its run group marked complete', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/reviews?review=${finishedReviewId}`);

    // The finished review appears under its run's group — marked complete
    // with its verdict — so the detail columns are never orphaned (D5).
    const finished = page.getByRole('button', { name: /finished review/ });
    await expect(finished).toBeVisible();
    await expect(finished).toHaveAttribute('aria-current', 'true');
    await expect(finished).toContainText('fail');
    // The running review shares the group.
    await expect(page.getByRole('button', { name: /live review/ })).toBeVisible();
    await expect(page.getByText(run.name)).toBeVisible();

    // The detail columns carry the finished review's verifications.
    await expect(
      page.getByRole('button', { name: /final-state/ }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /vehicle-state/ }),
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });

  test('a check recorded through the API lands on the open board without a refresh', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/reviews?review=${liveReviewId}`);
    await page.getByRole('button', { name: /structural/ }).click();
    await expect(
      page.getByRole('button', { name: /thrust-in-range/ }),
    ).toBeVisible();

    // Record a check through the GraphQL API (the same path the pyreviewer
    // sink adapter uses) while the board is open: the poll (D4) must pick
    // it up without a manual refresh.
    await recordCheckViaApi(
      page.request,
      liveReviewId,
      'structural',
      'poll-pin-check',
      'PASS',
      'ERROR',
      'Recorded mid-board to pin the poll loop',
    );
    await expect(
      page.getByRole('button', { name: /poll-pin-check/ }),
    ).toBeVisible({ timeout: 15_000 });

    expect(consoleErrors).toEqual([]);
  });

  test('the Run info section groups the reviews and deep-links to the board', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/run/${run.id}`);
    const section = page.getByRole('region', { name: 'Reviews' });
    await expect(section).toBeVisible();

    // Grouped by status (D6): the running review and the finished fail.
    await expect(section.getByText(/Running/)).toBeVisible();
    await expect(section.getByText(/Complete — fail/)).toBeVisible();

    // The finished review's row deep-links to the board with the review
    // selected.
    await section.getByRole('link', { name: /finished review/ }).click();
    await expect(page).toHaveURL(new RegExp(`/reviews\\?review=${finishedReviewId}`));
    await expect(
      page.getByRole('button', { name: /finished review/ }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(
      page.getByRole('button', { name: /final-state/ }),
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });

  test('anonymous navigation hits the wall; the API answers 401', async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: ANONYMOUS });
    const page = await context.newPage();

    await page.goto('/reviews');
    await expect(page).toHaveURL(/\/login\?target=%2Freviews/);

    const res = await context.request.post('/query', {
      data: { query: '{ runningReviews { id } }' },
    });
    expect(res.status()).toBe(401);

    await context.close();
  });

  test('the board, the review detail, and the Run info section pass axe WCAG 2.x AA', async ({
    page,
  }) => {
    // The board (D11: axe clean on the board, the review detail, and the
    // Run info section).
    await page.goto('/reviews');
    await expect(
      page.getByRole('heading', { name: 'Reviews', level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(run.name)).toBeVisible();
    await expectNoViolations(page, 'reviews board');

    // The review detail: a selection loads columns 2 and 3.
    await page.goto(`/reviews?review=${liveReviewId}`);
    await expect(
      page.getByRole('button', { name: /structural/ }),
    ).toBeVisible();
    await expectNoViolations(page, 'review detail');

    // The Run info section.
    await page.goto(`/run/${run.id}`);
    await expect(page.getByRole('region', { name: 'Reviews' })).toBeVisible();
    await expectNoViolations(page, 'run info reviews section');
  });
});
