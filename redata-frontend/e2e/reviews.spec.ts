import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  AUTH_STATE,
  COPILOT,
  createRun,
  deleteRunById,
  expectNoViolations,
  gql,
  uniqueName,
  watchConsoleErrors,
} from './helpers';

// The reviews slice's journeys (reviews design D4-D6, D11-D12, amendment
// A1, column 1 amended by A4): the two-pane board (EVERY review — running
// and complete — grouped by run, newest first, with a live name filter in
// the left pane; the selected review's header — status badge, stamp, chip
// counts, client properties — over collapsible verification sections with
// their checks nested inside one scroll), the Run info section's grouping
// and deep links, the polling loop (a check recorded through the API
// lands on an open board without a manual refresh), the anonymous wall on
// /reviews, and axe on the three surfaces. A1 also retires the page title:
// the nav tab is the only place marker, pinned as an absence — and A4 the
// section title with it.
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
  metadata?: Record<string, string>,
): Promise<string> {
  const input: Record<string, unknown> = { runId, name };
  if (startedAt !== undefined) input.startedAt = startedAt;
  if (metadata !== undefined) input.metadata = JSON.stringify(metadata);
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
  // The live review's started_at, captured at creation: under A4's
  // newest-first list the auto-selection lands on the most recently
  // started RUNNING review, and the fixture's is deterministically it
  // (created now; the demo review seeded earlier; the suite runs serial).
  let liveStartedAt: string;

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
      // fail, and a pass. The client metadata pins the header's properties
      // grid.
      liveStartedAt = `${new Date().toISOString().slice(0, 19)}Z`;
      const liveReview = await createReviewViaApi(
        api,
        id,
        'live review',
        liveStartedAt,
        { operator: 'e2e pilot', campaign: 'fixture-run' },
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

  test('the board carries no title or section heading; the list groups every review by run and auto-selects the most recent running one', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto('/reviews');

    // A1: the nav tab is the only place marker — the board renders no
    // page title (the old h1 is pinned absent). A4 retires the visible
    // "Running reviews" section title too: the list carries complete
    // reviews, and the runs page carries no section title; the region
    // keeps its accessible name and the filter box is the list's chrome.
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'Running reviews' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('searchbox', { name: 'Filter reviews' }),
    ).toBeVisible();

    // Every review appears under its run's group (A4) — running AND
    // complete — with the complete row carrying its verdict chip so it
    // does not read as stalled.
    await expect(page.getByText(run.name)).toBeVisible();
    const live = page.getByRole('button', { name: /live review/ });
    await expect(live).toBeVisible();
    await expect(live).toContainText('running');
    const finished = page.getByRole('button', { name: /finished review/ });
    await expect(finished).toBeVisible();
    await expect(finished).toContainText('fail');

    // The board's landing state (US-review.board's AC, under A4): with no
    // ?review= in the address, the pane selects the most recently started
    // RUNNING review — the fixture's, deterministically the newest running
    // review on the stack — and the selection lands in the URL WITHOUT any
    // click (CR-r1-1's pin: the auto-selection, not a prompt, is the
    // regression signal). The detail pane renders the review: its first
    // failing verification (structural) opens by default (A1), listing
    // its checks.
    await expect(live).toHaveAttribute('aria-current', 'true');
    await expect(page).toHaveURL(new RegExp(`review=${liveReviewId}`));
    await expect(
      page.getByRole('button', { name: /structural/ }),
    ).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: /recovery/ })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /thrust-in-range/ }),
    ).toBeVisible();
    await expect(page.getByText('Select a review.')).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  });

  test('the filter narrows the list live and says so when nothing matches', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto('/reviews');
    const filter = page.getByRole('searchbox', { name: 'Filter reviews' });
    await expect(page.getByRole('button', { name: /live review/ })).toBeVisible();

    // A review-name substring: the other row collapses out.
    await filter.fill('finished');
    await expect(
      page.getByRole('button', { name: /finished review/ }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /live review/ })).toHaveCount(0);

    // A run-name substring brings the run's rows back (case-insensitive).
    await filter.fill(run.name.toUpperCase().slice(0, 12));
    await expect(page.getByRole('button', { name: /live review/ })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /finished review/ }),
    ).toBeVisible();

    // Nothing matching says so.
    await filter.fill('no-such-review-zzz');
    await expect(page.getByText('No reviews match "no-such-review-zzz".')).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });

  test('the header carries the stamp, the running badge, the chip counts, and the client properties', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/reviews?review=${liveReviewId}`);
    const detail = page.getByRole('region', { name: 'Review detail' });

    // The status badge and the started/running/schema stamp (the fixture
    // review's started_at is captured at creation; the elapsed leg varies
    // with the clock, so it stays unpinned).
    await expect(detail.getByText('Running', { exact: true })).toBeVisible();
    const startedStamp = `${liveStartedAt.slice(0, 19).replace('T', ' ')} UTC`;
    await expect(detail.getByText(new RegExp(`started ${startedStamp}`))).toBeVisible();
    await expect(detail.getByText(/schema v1/)).toBeVisible();

    // The chip row's counts partition the check rows (D3's split: fail
    // counts error-severity fails, warning counts warning-severity
    // fails). The fixture's seven checks: 2 pass, 1 error-severity fail,
    // 3 warning-severity fails, 1 error status. Declared BEFORE the poll
    // test, which adds an eighth check to this review.
    await expect(detail.getByText('7 checks', { exact: true })).toBeVisible();
    await expect(detail.getByText('2 pass', { exact: true })).toBeVisible();
    await expect(detail.getByText('1 fail', { exact: true })).toBeVisible();
    await expect(detail.getByText('1 error', { exact: true })).toBeVisible();
    await expect(detail.getByText('3 warning', { exact: true })).toBeVisible();

    // The client metadata renders as the properties grid.
    await expect(detail.getByText('operator')).toBeVisible();
    await expect(detail.getByText('e2e pilot')).toBeVisible();
    await expect(detail.getByText('campaign')).toBeVisible();
    await expect(detail.getByText('fixture-run')).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });

  test('sections follow the A1 default expansion and fold/unfold on their header', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/reviews?review=${liveReviewId}`);

    // A1's recorded choice: the first verification whose aggregate is
    // fail or error opens by default — the fixture's structural (FAIL,
    // first recorded) — with every other section folded until clicked.
    await expect(
      page.getByRole('button', { name: /structural/ }),
    ).toHaveAttribute('aria-expanded', 'true');
    const thermal = page.getByRole('button', { name: /thermal/ });
    await expect(thermal).toHaveAttribute('aria-expanded', 'false');
    await expect(
      page.getByRole('button', { name: /skin-temp/ }),
    ).toHaveCount(0);

    // Clicking a folded section opens it; clicking again folds it.
    await thermal.click();
    await expect(thermal).toHaveAttribute('aria-expanded', 'true');
    await expect(
      page.getByRole('button', { name: /skin-temp/ }),
    ).toBeVisible();

    await thermal.click();
    await expect(thermal).toHaveAttribute('aria-expanded', 'false');
    await expect(
      page.getByRole('button', { name: /skin-temp/ }),
    ).toHaveCount(0);

    // The default-open section still lists its checks.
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
    const regionId = await toggle.getAttribute('aria-controls');
    expect(regionId).toBeTruthy();
    const region = page.locator(`[id="${regionId}"]`);
    await expect(region).toBeHidden();

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(region).toBeVisible();
    // The full message and the pretty-printed details live in the region
    // (the row's truncated message is a sibling, so scoping to the
    // region is what pins the expansion).
    await expect(region).toContainText('Thrust out of band at T+42 s');
    await expect(region).toContainText('"peak_lbf": 950');

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(region).toBeHidden();

    expect(consoleErrors).toEqual([]);
  });

  test('a deep-linked finished review joins its run group marked complete', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/reviews?review=${finishedReviewId}`);

    // A4: the complete review is simply in the list — under its run's
    // group, marked complete with its verdict — and the deep link selects
    // it (D5's join is gone with the list's cutoff).
    const finished = page.getByRole('button', { name: /finished review/ });
    await expect(finished).toBeVisible();
    await expect(finished).toHaveAttribute('aria-current', 'true');
    await expect(finished).toContainText('fail');
    // The running review shares the group.
    await expect(page.getByRole('button', { name: /live review/ })).toBeVisible();
    await expect(page.getByText(run.name)).toBeVisible();

    // The detail pane carries the finished review's verifications: the
    // failing final-state section opens by default (A1), its check listed.
    await expect(
      page.getByRole('button', { name: /final-state/ }),
    ).toHaveAttribute('aria-expanded', 'true');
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
    // The structural section is open by default (A1) — the new check
    // lands inside it without any click.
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
      data: { query: '{ reviews { id } }' },
    });
    expect(res.status()).toBe(401);

    await context.close();
  });

  test('the board, the review detail, and the Run info section pass axe WCAG 2.x AA', async ({
    page,
  }) => {
    // The board (D11: axe clean on the board, the review detail, and the
    // Run info section). A4: no section title; the filter box is the
    // list's chrome.
    await page.goto('/reviews');
    await expect(
      page.getByRole('searchbox', { name: 'Filter reviews' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
    await expect(page.getByText(run.name)).toBeVisible();
    await expectNoViolations(page, 'reviews board');

    // The review detail: a selection loads the header and the sections.
    await page.goto(`/reviews?review=${liveReviewId}`);
    await expect(
      page.getByRole('region', { name: 'Review detail' }),
    ).toBeVisible();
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

// Amendment A5: deleting a review from the Run info UI — the first review
// mutation that destroys evidence. Each test carries its own review so the
// deletion test cannot starve the refusal or axe pins.
test.describe('review deletion (amendment A5)', () => {
  let run: { id: string; name: string };

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: AUTH_STATE,
    });
    try {
      const name = uniqueName('e2e review delete');
      const id = await createRun(api, name);
      run = { id, name };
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

  /** A review with the given check count, created through the API. */
  async function reviewWithChecks(
    api: APIRequestContext,
    name: string,
    checks: number,
  ): Promise<string> {
    const reviewId = await createReviewViaApi(api, run.id, name);
    for (let i = 0; i < checks; i += 1) {
      await recordCheckViaApi(
        api,
        reviewId,
        'structural',
        `check-${i}`,
        'PASS',
        'ERROR',
        `Check ${i} of ${name}`,
      );
    }
    return reviewId;
  }

  test('the row confirms the deletion, then the review and its checks are gone', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const reviewId = await reviewWithChecks(page.request, 'delete me review', 2);

    await page.goto(`/run/${run.id}`);
    const section = page.getByRole('region', { name: 'Reviews' });
    const row = section.getByRole('link', { name: /delete me review/ });
    await expect(row).toBeVisible();

    // The confirm dialog names the review, its check count, and the
    // permanence — the deletion is not recreatable, so it gets the
    // ceremony saved views do not.
    await section
      .getByRole('button', { name: 'Delete review delete me review' })
      .click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('delete me review');
    await expect(dialog).toContainText('2 recorded checks');
    await expect(dialog).toContainText('This cannot be undone.');

    // Cancel leaves the review alone.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toBeVisible();

    // Confirm deletes: the row leaves the section...
    await section
      .getByRole('button', { name: 'Delete review delete me review' })
      .click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(
      section.getByRole('link', { name: /delete me review/ }),
    ).toHaveCount(0);

    // ...and the review query misses loudly — the checks went with it (the
    // cascade is the store's contract, pinned there).
    const data = await gql<{ review: { id: string } | null }>(
      page.request,
      'query($id: ID!) { review(id: $id) { id } }',
      { id: reviewId },
    );
    expect(data.review).toBeNull();

    expect(consoleErrors).toEqual([]);
  });

  test('a non-creator non-admin is refused with the reason', async ({
    browser,
    request,
  }) => {
    // Copilot signs in through the real IdP form (the rbac spec's
    // pattern): an explicitly anonymous context, because the config-level
    // storageState would otherwise hand it the pilot session.
    const copilotContext = await browser.newContext({
      storageState: ANONYMOUS,
    });
    const copilotPage = await copilotContext.newPage();
    await copilotPage.goto('/login');
    await copilotPage.getByRole('link', { name: 'Sign in' }).click();
    await copilotPage.fill('#username', COPILOT.username);
    await copilotPage.fill('#password', COPILOT.password);
    await copilotPage.click('#kc-login');
    await expect(
      copilotPage.getByRole('button', { name: 'Account' }),
    ).toBeVisible();

    // The review belongs to pilot (the config-level session — the
    // creator); copilot holds no role on the instance — the gate refuses
    // with the creator-or-admin reason.
    const reviewId = await reviewWithChecks(request, 'pilot-owned review', 0);
    const res = await copilotContext.request.post('/query', {
      data: {
        query: 'mutation($id: ID!) { deleteReview(id: $id) }',
        variables: { id: reviewId },
      },
    });
    const body = (await res.json()) as {
      errors?: { message: string }[];
    };
    expect(body.errors?.[0]?.message).toContain(
      'requires being its creator or the admin role',
    );

    await copilotContext.close();
  });

  test('the confirm dialog passes axe WCAG 2.x AA', async ({ page }) => {
    await reviewWithChecks(page.request, 'axe delete review', 1);
    await page.goto(`/run/${run.id}`);
    const section = page.getByRole('region', { name: 'Reviews' });
    await expect(
      section.getByRole('link', { name: /axe delete review/ }),
    ).toBeVisible();
    await section
      .getByRole('button', { name: 'Delete review axe delete review' })
      .click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expectNoViolations(page, 'review delete dialog');
  });
});
