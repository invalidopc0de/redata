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
  firstRowPlotWidth,
  gql,
  rowWithLegend,
  scopeRuns,
  uniqueName,
  uploadAndWaitComplete,
  watchConsoleErrors,
} from './helpers';

// Covers the plot-link slice of docs/user-stories.md:
//   US-ts.snapshot        (one-click capture — the round-trip below)
//   US-ts.snapshot-explore (Explore in snapshot mode: seeding, freedom,
//                          branching, not-found, deleted source)
// plus the axe scans the stories require (snapshot mode + not-found notice
// + the capture popover). Round 6: naming removed (snapshots fully
// immutable), the provenance strip replaced by the capture popover, and the
// recipient view is chrome-free.
//
// The upload/poll helpers are shared (helpers.ts: same fixture Parquet,
// same job-settling contract); the fixture's two channels (thrust [lbf],
// ego) at 2026-12-01T00:00:00Z → 00:09:59Z drive every check.
//
// Prerequisite: a running reData instance with the snapshot GraphQL surface —
// skaffold dev (:18090) or the compose stack.

test.describe.configure({ timeout: 180_000 });

/** The series query input as the wire carries it (the frozen triple). */
interface SeriesInput {
  channelIds: string[];
  from: string;
  to: string;
  buckets: number;
}

/**
 * The createPlotSnapshot mutation's input as the wire carries it: the
 * frozen definition — the QUERIED range plus the visible zoom window when
 * the capture was zoomed (D7's zoom refinement; both-or-neither).
 */
interface SnapshotInput extends SeriesInput {
  zoomFrom?: string;
  zoomTo?: string;
}

/** Capture every series query's input, in issue order. */
function captureSeriesInputs(page: Page): SeriesInput[] {
  const inputs: SeriesInput[] = [];
  page.on('request', (req) => {
    const body = req.postData();
    if (!body?.includes('series(input')) return;
    try {
      const parsed = JSON.parse(body) as {
        variables?: { input?: SeriesInput };
      };
      const input = parsed.variables?.input;
      if (input?.from && input?.to) inputs.push(input);
    } catch {
      // Not a parseable GraphQL body — ignore.
    }
  });
  return inputs;
}

/**
 * Explore with runs in scope. D11: a bare /explore starts EMPTY — the
 * runs are added through the real "+" dialog (the only page-level entry
 * besides ?run=). Defaults to the fixture pair; the deleted-source test
 * scopes its own run instead.
 */
async function gotoExplore(
  page: Page,
  runs: string[] = [runA.name, runB.name],
) {
  await page.goto('/explore');
  await expect(
    page.getByRole('tree', { name: 'Runs and telemetry channels' }),
  ).toBeVisible();
  await scopeRuns(page, runs);
}

async function expandRun(page: Page, runName: string) {
  await page
    .getByRole('treeitem', { name: runName })
    .getByRole('button', { name: `Expand ${runName}` })
    .click();
}

/**
 * The plot toolbar's capture button — scoped to the plot region and matched
 * exactly: a run name containing "Snapshot" would otherwise collide with the
 * tree's expand/collapse buttons (strict mode).
 */
function snapshotToolButton(page: Page) {
  return page
    .getByRole('region', { name: 'Plot' })
    .getByRole('button', { name: 'Snapshot', exact: true });
}

/** The channel ids of a run's ingested fixture (name → id). */
async function channelIdsByName(
  request: APIRequestContext,
  runId: string,
): Promise<Record<string, string>> {
  const data = await gql<{ runChannels: { id: string; name: string }[] }>(
    request,
    'query($runId: ID!) { runChannels(runId: $runId) { id name } }',
    { runId },
  );
  return Object.fromEntries(data.runChannels.map((c) => [c.name, c.id]));
}

const SNAPSHOT_URL_RE = /\/explore\/snapshot\/[a-z0-9]+/;

// Shared setup: two runs with the fixture ingested (same shape as the
// explore suite — uploads take a few seconds each, so once per file).
// Module-level: gotoExplore's D11 scoping default reads their names.
let runA: { id: string; name: string };
let runB: { id: string; name: string };

test.describe('plot snapshots', () => {
  const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

  /**
   * One-click capture on this page: click, wait for the polite
   * announcement to settle, and return the snapshot URL from the
   * clipboard. Capture is NON-MUTATING and repeatable (Mark, 2026-12-06):
   * the link arrives via the clipboard, never the address bar — the user
   * stays exactly where they are. Grants the clipboard permission on the
   * page's context first (the click gesture satisfies the browser's
   * user-activation requirement).
   */
  async function captureViaClipboard(page: Page): Promise<string> {
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], {
        origin: baseURL,
      });
    await snapshotToolButton(page).click();
    await expect(page.getByRole('status')).toContainText('Snapshot created');
    const url = await page.evaluate(() => navigator.clipboard.readText());
    expect(url, 'the snapshot link is copied to the clipboard').toMatch(
      SNAPSHOT_URL_RE,
    );
    return url;
  }

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
    try {
      const nameA = uniqueName('e2e plotlink A');
      const nameB = uniqueName('e2e plotlink B');
      const idA = await createRun(api, nameA);
      const idB = await createRun(api, nameB);
      await uploadAndWaitComplete(api, idA);
      await uploadAndWaitComplete(api, idB);
      runA = { id: idA, name: nameA };
      runB = { id: idB, name: nameB };
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
    try {
      if (runA) await deleteRunById(api, runA.id);
      if (runB) await deleteRunById(api, runB.id);
    } finally {
      await api.dispose();
    }
  });

  test('baseline round-trip: capture → link → frozen re-query; freedom + branch', async ({
    browser,
  }) => {
    // Clipboard assertions need the granted permission on the app's origin.
    const context = await browser.newContext();
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: baseURL,
    });
    const page = await context.newPage();
    const consoleErrors = watchConsoleErrors(page);
    const seriesInputs = captureSeriesInputs(page);
    // The createPlotSnapshot mutation's input — the frozen definition.
    // The row stack queries PER ROW (each add is its own row's query), so
    // the last series query is a single row's, NOT the flat plotted set's
    // — the mutation is the honest reader of the frozen triple (the zoom
    // test's idiom).
    const snapshotMutations: SnapshotInput[] = [];
    page.on('request', (req) => {
      const body = req.postData();
      if (!body?.includes('createPlotSnapshot(input')) return;
      try {
        const parsed = JSON.parse(body) as {
          variables?: { input?: SnapshotInput };
        };
        if (parsed.variables?.input)
          snapshotMutations.push(parsed.variables.input);
      } catch {
        // Not a parseable GraphQL body — ignore.
      }
    });

    // Plot the fixture's two channels from run A (the committed triple:
    // both ids in plot order, the union range, the bucket count in use).
    // Each add starts its OWN row (a channel lives in exactly one row);
    // the tree's per-row + button is gone with the chips — Enter on the
    // focused row is the keyboard add path.
    await gotoExplore(page);
    await expandRun(page, runA.name);
    const ids = await channelIdsByName(page.request, runA.id);
    await page.getByRole('treeitem', { name: /thrust \(lbf\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(rowWithLegend(page, 'thrust (lbf)')).toHaveCount(1);
    await page.getByRole('treeitem', { name: /^ego$/ }).focus();
    await page.keyboard.press('Enter');
    await expect(rowWithLegend(page, 'ego')).toHaveCount(1);

    // plot-resolution: the FIRST add ran before the plot mounted — the
    // pre-measurement fallback (D1), trimmed by the density floor to the
    // 599 one-second buckets the fixture's 600 samples can fill — and the
    // second add derives the count from the mounted row's measured pixel
    // width, capped the same way. The measured element is the row's chart
    // container (what getPlotWidth reads — the legend column takes w-48
    // of the pane).
    const DENSITY_CAP = 599; // 600 fixture samples over 599 s → 1 Hz
    const first = seriesInputs[0];
    expect(first.buckets).toBe(DENSITY_CAP);
    const plotWidth = await firstRowPlotWidth(page);
    expect(plotWidth).toBeGreaterThan(0);

    // One click: the link lands in the clipboard (the click gesture
    // satisfies the browser requirement) — and NOTHING else changes: the
    // address bar keeps showing the live page, and no series query fires
    // (capture is non-mutating and repeatable, Mark 2026-12-06 — "it should
    // not modify the user's current view"). The confirmation is the popover
    // anchored to the button (round 6 — it replaced the provenance strip).
    const seriesBeforeCapture = seriesInputs.length;
    await snapshotToolButton(page).click();
    await expect(page.getByRole('status')).toContainText(
      'Snapshot created — link copied',
    );
    const snapshotUrl = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(snapshotUrl, 'the snapshot link is copied to the clipboard').toMatch(
      SNAPSHOT_URL_RE,
    );
    const code = snapshotUrl.slice('/explore/snapshot/'.length);
    expect(page).toHaveURL(/\/explore$/); // the user stays put
    // The capture popover: confirmation + the Copy-link row.
    const popover = page.getByRole('dialog', { name: 'Snapshot captured' });
    await expect(popover).toBeVisible();
    await expect(popover).toContainText('Snapshot created — link copied');
    await expect(
      popover.getByRole('button', { name: 'Copy link' }),
    ).toBeVisible();
    expect(seriesInputs.length).toBe(seriesBeforeCapture); // no re-query

    // The truth of what capture freezes: the mutation's input — the flat
    // plotted set in row order, the queried range, the committed bucket
    // count (the row stack's per-row queries are NOT the flat set's; the
    // mutation is the only honest reader of the frozen triple).
    expect(snapshotMutations.length).toBeGreaterThanOrEqual(1);
    const frozen = snapshotMutations[0];
    expect(frozen.channelIds).toEqual([ids.thrust, ids.ego]);
    expect(frozen.buckets).toBe(Math.min(plotWidth, DENSITY_CAP));
    expect(Date.parse(frozen.from)).toBeLessThan(Date.parse(frozen.to));

    // Repeatable: a second click mints a NEW code and copies its link —
    // the view never moved between the two captures.
    await expect(snapshotToolButton(page)).toBeEnabled();
    await snapshotToolButton(page).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .not.toBe(snapshotUrl);
    const secondUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(secondUrl).toMatch(SNAPSHOT_URL_RE);
    expect(secondUrl.slice('/explore/snapshot/'.length)).not.toBe(code);
    expect(page).toHaveURL(/\/explore$/);
    expect(seriesInputs.length).toBe(seriesBeforeCapture);
    // The popover re-shows with the latest capture (one popover, not two).
    await expect(popover).toBeVisible();
    await expect(popover).toHaveCount(1);

    // A recipient's fresh context opens the shared link: the seeded session
    // re-queries through the series path with EXACTLY the frozen triple.
    const recipientContext = await browser.newContext();
    const recipient = await recipientContext.newPage();
    const seededInputs = captureSeriesInputs(recipient);
    await recipient.goto(snapshotUrl);
    // The seed lands as ONE row over the captured channels (the chips are
    // gone; the row's legend carries them both).
    const seededRow = rowWithLegend(recipient, 'thrust (lbf)');
    await expect(seededRow).toHaveCount(1, { timeout: 60_000 });
    await expect(seededRow).toContainText('ego');
    // Round 6: the recipient's view is INDISTINGUISHABLE from a self-built
    // session — no snapshot chrome of any kind (the URL is the only
    // provenance); the strip is gone and nothing replaced it.
    await expect(
      recipient.getByRole('group', { name: 'Snapshot' }),
    ).toHaveCount(0);
    const seeded = seededInputs[seededInputs.length - 1];
    expect(seeded.channelIds).toEqual(frozen.channelIds);
    // The range round-trips through Postgres timestamptz + RFC3339
    // (millisecond rendering), so compare instants, not wire strings.
    expect(Date.parse(seeded.from)).toBe(Date.parse(frozen.from));
    expect(Date.parse(seeded.to)).toBe(Date.parse(frozen.to));
    expect(seeded.buckets).toBe(frozen.buckets);

    // Freedom check: the seeded session is a live baseline — add a cross-run
    // channel and remove one; none of it writes back to the snapshot.
    // The recipient's scope is the captured run (the seed unions it); the
    // cross-run channel means adding run B through the dialog first (D11).
    await scopeRuns(recipient, [runB.name]);
    await expandRun(recipient, runB.name);
    // The cross-run thrust: focus its tree row and press Enter — it starts
    // its OWN row; the seeded row keeps both of its channels (a channel
    // lives in exactly one row, and these are different channels).
    await recipient
      .locator(`#group-run-${runB.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .focus();
    await recipient.keyboard.press('Enter');
    await expect(rowWithLegend(recipient, 'thrust (lbf)')).toHaveCount(2);
    // Removing one channel (ego) out of the seeded row: the row's × would
    // drop the WHOLE row, so the removal rides the inspector (select the
    // channel → "Remove from plot") — the per-channel surface.
    await expandRun(recipient, runA.name);
    await recipient
      .locator(`#group-run-${runA.id}`)
      .getByRole('treeitem', { name: /^ego$/ })
      .click();
    const recipientInspector = recipient.getByRole('complementary', {
      name: 'Inspector',
    });
    await expect(
      recipientInspector.getByRole('button', { name: 'Remove from plot' }),
    ).toBeVisible();
    await recipientInspector
      .getByRole('button', { name: 'Remove from plot' })
      .click();
    // The seeded row survives minus ego: no row's legend carries it any
    // more, and both thrust rows stand. Identical legends can't tell the
    // runs apart any more (the per-row label carries no cross-row suffix)
    // — the branch capture's wire triple below is the disambiguation.
    await expect(rowWithLegend(recipient, 'ego')).toHaveCount(0);
    await expect(rowWithLegend(recipient, 'thrust (lbf)')).toHaveCount(2);

    // The original definition is untouched: re-opening the code in another
    // fresh context replays the captured triple, not the modified session's.
    const verifyContext = await browser.newContext();
    const verify = await verifyContext.newPage();
    const reopenedInputs = captureSeriesInputs(verify);
    await verify.goto(snapshotUrl);
    await expect(rowWithLegend(verify, 'ego')).toBeVisible({ timeout: 60_000 });
    const reopened = reopenedInputs[reopenedInputs.length - 1];
    expect(reopened.channelIds).toEqual(frozen.channelIds);
    expect(Date.parse(reopened.from)).toBe(Date.parse(frozen.from));
    expect(Date.parse(reopened.to)).toBe(Date.parse(frozen.to));
    expect(reopened.buckets).toBe(frozen.buckets);

    // Branch check: capturing the modified session mints a NEW code —
    // baselines are reset points, never edited in place (D4). Capture is
    // non-mutating: the recipient stays on the baseline URL and the new
    // link arrives via the clipboard.
    await recipientContext.grantPermissions(
      ['clipboard-read', 'clipboard-write'],
      { origin: baseURL },
    );
    await snapshotToolButton(recipient).click();
    await expect(recipient.getByRole('status')).toContainText(
      'Snapshot created — link copied',
    );
    expect(recipient).toHaveURL(snapshotUrl); // the user stays put
    const branchUrl = await recipient.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(branchUrl).toMatch(SNAPSHOT_URL_RE);
    expect(branchUrl.slice('/explore/snapshot/'.length)).not.toBe(code);
    // The branch capture confirms in the popover on the recipient's page;
    // the baseline itself stays chrome-free (round 6).
    await expect(
      recipient.getByRole('dialog', { name: 'Snapshot captured' }),
    ).toBeVisible();
    await expect(
      recipient.getByRole('group', { name: 'Snapshot' }),
    ).toHaveCount(0);

    // The branch froze the MODIFIED triple, not the baseline's: open the
    // branch URL in a fresh context and request-capture its seeded view's
    // series query (the baseline round-trip's idiom). The modified session
    // had added the cross-run thrust and removed ego — a buggy capture that
    // froze the baseline would not match.
    const idsB = await channelIdsByName(page.request, runB.id);
    const branchContext = await browser.newContext();
    const branch = await branchContext.newPage();
    const branchInputs = captureSeriesInputs(branch);
    await branch.goto(branchUrl);
    // The branch's seed lands as ONE row over the MODIFIED set (the
    // cross-run thrust replaced ego): the row's legend carries both
    // thrusts — within one row the labels disambiguate with the run
    // name ("thrust (lbf)" and "thrust (lbf) — <runB>"), and the wire
    // triple below is the disambiguation of record.
    const branchRow = rowWithLegend(branch, 'thrust (lbf)');
    await expect(branchRow).toHaveCount(1, { timeout: 60_000 });
    await expect(branchRow.locator('li')).toHaveCount(2);
    const branchSeeded = branchInputs[branchInputs.length - 1];
    expect(branchSeeded.channelIds).toEqual([ids.thrust, idsB.thrust]);
    // The modified session's queried range (the fixture's full span — the
    // add/remove kept it) and buckets; compare instants, not wire strings.
    expect(Date.parse(branchSeeded.from)).toBe(Date.parse(frozen.from));
    expect(Date.parse(branchSeeded.to)).toBe(Date.parse(frozen.to));
    expect(branchSeeded.buckets).toBe(frozen.buckets);

    // …and the baseline is STILL untouched after the branch: re-open the
    // original code and re-assert the original frozen triple.
    await verify.reload();
    await expect(rowWithLegend(verify, 'ego')).toBeVisible({ timeout: 60_000 });
    const reopenedAgain = reopenedInputs[reopenedInputs.length - 1];
    expect(reopenedAgain.channelIds).toEqual(frozen.channelIds);
    expect(Date.parse(reopenedAgain.from)).toBe(Date.parse(frozen.from));
    expect(Date.parse(reopenedAgain.to)).toBe(Date.parse(frozen.to));
    expect(reopenedAgain.buckets).toBe(frozen.buckets);
    await branchContext.close();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
    await context.close();
    await recipientContext.close();
    await verifyContext.close();
  });

  test('zoomed capture: queried range + zoom window on the wire; recipient opens zoomed; Zoom to Fit returns to the full run', async ({
    browser,
  }) => {
    // Mark, 2026-12-06 (zoom-viewport redesign): "the query range should
    // be the same after a snapshot for the current user and even for the
    // snapshot. In addition to the query range, store the zoom timestamps
    // so that the same graph is zoomed into the same times when the user
    // shares the snapshot." — from/to are the QUERIED range; the visible
    // window rides alongside as zoomFrom/zoomTo.
    //
    // Amendment A1 (map-zoom) and the density floor shape the flow this
    // test drives: the fixture data is 1 Hz, so a drag-zoom's settle finds
    // the window's pixel density unsupportable — the floor-aware deadband
    // holds the committed query (no re-query burns), and the drag window
    // stays strictly inside the queried range: exactly the state capture
    // freezes as zoomFrom/zoomTo. And "Zoom to Fit" returns to the FULL-RUN
    // overview (the union of the channels' bounds), not the queried range.
    const context = await browser.newContext();
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: baseURL,
    });
    const page = await context.newPage();
    const consoleErrors = watchConsoleErrors(page);
    const seriesInputs = captureSeriesInputs(page);
    // The createPlotSnapshot mutation's input — the frozen definition is
    // the assertion target (same request-capture idiom as the series
    // queries).
    const snapshotMutations: SnapshotInput[] = [];
    page.on('request', (req) => {
      const body = req.postData();
      if (!body?.includes('createPlotSnapshot(input')) return;
      try {
        const parsed = JSON.parse(body) as {
          variables?: { input?: SnapshotInput };
        };
        if (parsed.variables?.input)
          snapshotMutations.push(parsed.variables.input);
      } catch {
        // Not a parseable GraphQL body — ignore.
      }
    });

    await gotoExplore(page);
    await expandRun(page, runA.name);
    await page.getByRole('treeitem', { name: /thrust \(lbf\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(rowWithLegend(page, 'thrust (lbf)')).toHaveCount(1);
    await expect
      .poll(() => seriesInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    const queried = seriesInputs[seriesInputs.length - 1];

    const plot = page.getByRole('region', { name: 'Plot' });
    const reloadButton = plot.getByRole('button', {
      name: 'Refresh',
    });
    // The first query has landed and the plot is interactive: the reload
    // button enables only on a settled status — the same signal the
    // one-operation-at-a-time rule keys on.
    await expect(reloadButton).toBeEnabled();

    // drag-select zoom over the canvas (the plot's native cursor drag)…
    const canvas = plot.locator('canvas').first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(
      box!.x + box!.width * 0.3,
      box!.y + box!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.6,
      box!.y + box!.height * 0.5,
      {
        steps: 10,
      },
    );
    await page.mouse.up();
    // …and the settle after it burns NO query on this fixture: the data is
    // 1 Hz (600 samples over 599 s), so the window's pixel density wants
    // buckets finer than the samples can fill — the floor-aware deadband
    // compares the EFFECTIVE required width (never finer than the sample
    // interval, the width the density-capped query would run at anyway)
    // and holds the committed query. A re-query here would return empty
    // buckets — gaps, not detail. The window rides strictly inside the
    // queried range as a pure lens: the state capture freezes as
    // zoomFrom/zoomTo.
    await page.waitForTimeout(800);
    expect(seriesInputs.length).toBe(1); // W0 only — no re-query landed

    const seriesBeforeCapture = seriesInputs.length;
    await snapshotToolButton(page).click();
    await expect(page.getByRole('status')).toContainText(
      'Snapshot created — link copied',
    );
    // Non-mutating: the user stays on the live page; no re-query.
    expect(page).toHaveURL(/\/explore$/);
    expect(seriesInputs.length).toBe(seriesBeforeCapture);

    expect(snapshotMutations).toHaveLength(1);
    const frozen = snapshotMutations[0];
    expect(frozen.channelIds).toEqual(queried.channelIds);
    // The frozen count is the committed one — the first add's pre-
    // measurement fallback, trimmed by the density floor to the 599
    // one-second buckets the fixture's 600 samples can fill.
    expect(frozen.buckets).toBe(queried.buckets);
    // from/to are the QUERIED range (W0 — the saturated zoom-in never
    // re-queried, so the queried range is still the first one)…
    expect(Date.parse(frozen.from)).toBe(Date.parse(queried.from));
    expect(Date.parse(frozen.to)).toBe(Date.parse(queried.to));
    // …and the drag window rides alongside, strictly inside W0: its edges
    // sit ~30% of the span inside the queried range — hundreds of
    // bucket-widths at this resolution — so the strict inequalities hold
    // with room to spare.
    expect(frozen.zoomFrom).toBeTruthy();
    expect(frozen.zoomTo).toBeTruthy();
    expect(Date.parse(frozen.zoomFrom!)).toBeGreaterThan(
      Date.parse(queried.from),
    );
    expect(Date.parse(frozen.zoomTo!)).toBeLessThan(Date.parse(queried.to));
    expect(Date.parse(frozen.zoomFrom!)).toBeLessThan(
      Date.parse(frozen.zoomTo!),
    );

    const snapshotUrl = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(snapshotUrl).toMatch(SNAPSHOT_URL_RE);
    // The echo renders the replay boundaries at millisecond precision
    // (the sub-second fix — Go's time.RFC3339 used to drop fractions);
    // the floored-to-the-second comparison idiom is kept for robustness
    // against float representations of the pixel-drag edges (the
    // baseline round-trip's idiom). The Go handler test pins the exact
    // millisecond rendering.
    const second = (iso: string) => Math.floor(Date.parse(iso) / 1000);

    // The recipient's seeded session replays the QUERIED range…
    const recipientContext = await browser.newContext();
    const recipient = await recipientContext.newPage();
    const seededInputs = captureSeriesInputs(recipient);
    await recipient.goto(snapshotUrl);
    await expect(rowWithLegend(recipient, 'thrust (lbf)')).toHaveCount(1, {
      timeout: 60_000,
    });
    const seeded = seededInputs[seededInputs.length - 1];
    expect(seeded.channelIds).toEqual(frozen.channelIds);
    expect(second(seeded.from)).toBe(second(queried.from));
    expect(second(seeded.to)).toBe(second(queried.to));
    expect(seeded.buckets).toBe(frozen.buckets);

    // …and opens ZOOMED to the frozen window: "Refresh"
    // re-queries exactly what is on screen — the request must carry the
    // echoed window (the initial viewport is the zoom window, not the
    // plain queried range).
    await recipient
      .getByRole('button', { name: 'Refresh' })
      .click();
    await expect
      .poll(() => seededInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const viewport = seededInputs[seededInputs.length - 1];
    expect(second(viewport.from)).toBe(second(frozen.zoomFrom!));
    expect(second(viewport.to)).toBe(second(frozen.zoomTo!));

    // Reset-zoom parity — on the recipient page itself: the viewport echo
    // above committed the zoom window as its queried range, so "Reset
    // zoom" is a real range change (amendment A1) — it re-queries at the
    // FULL-RUN overview, the union of the channels' bounds. For this
    // single-channel fixture that is exactly the range the first live add
    // queried (`queried` — the catalog bounds). The wait for the reload
    // button matters: a reset during the echo's load is skipped by the
    // one-operation-at-a-time rule. (A FRESH snapshot context would not
    // work here: its queried range is the full run already, so the reset
    // there is a lens-only no-op — the guard skips the re-query.)
    await expect(
      recipient
        .getByRole('region', { name: 'Plot' })
        .getByRole('button', { name: 'Refresh' }),
    ).toBeEnabled();
    await recipient.getByRole('button', { name: 'Zoom to Fit' }).click();
    await expect
      .poll(() => seededInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(3);
    const reset = seededInputs[seededInputs.length - 1];
    // The reset range derives from the same catalog bounds as the first
    // live query — the edges agree to the instant; the bucket tolerance
    // is kept for float noise in the RFC3339 round trips.
    const BUCKET_TOLERANCE_MS = 2500;
    expect(
      Math.abs(Date.parse(reset.from) - Date.parse(queried.from)),
      'Zoom to Fit returns to the full-run overview (from edge)',
    ).toBeLessThanOrEqual(BUCKET_TOLERANCE_MS);
    expect(
      Math.abs(Date.parse(reset.to) - Date.parse(queried.to)),
      'Zoom to Fit returns to the full-run overview (to edge)',
    ).toBeLessThanOrEqual(BUCKET_TOLERANCE_MS);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
    await context.close();
    await recipientContext.close();
  });

  test('unknown code: not-found callout over a normal, usable Explore', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto('/explore/snapshot/zzzzzzzzzz');
    await expect(page.getByRole('alert')).toContainText(
      'Snapshot not found — exploring live data',
    );
    // Never a dead end: the tree is live and plotting still works. The
    // scope starts empty (D11) — the run goes in through the dialog, the
    // same path as any fresh Explore.
    await scopeRuns(page, [runA.name]);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    await expect(tree).toBeVisible();
    await expandRun(page, runA.name);
    await tree
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .focus();
    await page.keyboard.press('Enter');
    await expect(rowWithLegend(page, 'thrust (lbf)')).toHaveCount(1);
    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('deleted source: loud callout with the server message; workspace usable', async ({
    page,
  }) => {
    // No console watcher: the deleted-source series failure logs network
    // noise by design (same exemption as the failed add/remove test in
    // timeseries.spec.ts) — the callout IS the contract here.
    const runName = uniqueName('e2e plotlink deleted');
    const runId = await createRun(page.request, runName);
    let runDeleted = false;
    try {
      await uploadAndWaitComplete(page.request, runId);
      // Scope THIS test's run (not the fixture pair): the callout is
      // about its deleted source, and the tree stays minimal around it.
      await gotoExplore(page, [runName]);
      await expandRun(page, runName);
      await page.getByRole('treeitem', { name: /thrust \(lbf\)/ }).focus();
      await page.keyboard.press('Enter');
      await expect(rowWithLegend(page, 'thrust (lbf)')).toHaveCount(1);
      // Capture is non-mutating: the link arrives via the clipboard and
      // the page stays put — open the code explicitly to seed from it.
      const snapshotUrl = await captureViaClipboard(page);

      // Delete the source run out from under the snapshot (no FK by design —
      // the citation survives; the data fails loudly, D2).
      await deleteRunById(page.request, runId);
      runDeleted = true;

      await page.goto(snapshotUrl);
      const plot = page.getByRole('region', { name: 'Plot' });
      // The server's message names the missing channel.
      await expect(plot.getByRole('alert')).toContainText('channel not found', {
        timeout: 60_000,
      });
      // Round 6: no snapshot chrome — the seeded view is chrome-free even
      // in failure (the callout is an alert, not provenance chrome); the
      // workspace returns to a normal, usable state.
      await expect(page.getByRole('group', { name: 'Snapshot' })).toHaveCount(
        0,
      );
      await expect(
        plot.getByText('Drag a channel here, or focus one in the tree'),
      ).toBeVisible();
      await expect(
        page.getByRole('tree', { name: 'Runs and telemetry channels' }),
      ).toBeVisible();
    } finally {
      if (!runDeleted) await deleteRunById(page.request, runId);
    }
  });

  test('?run= deep-link: the RunInfo link opens Explore with the run expanded; unknown id ignored', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/run/${runA.id}`);
    // The jump lives in the page header now (demo pass, D12): top-of-page,
    // always available — the Telemetry section is no longer its home.
    await page.getByRole('link', { name: 'Explore channels' }).click();

    // The link carries the run as an entry hint…
    await expect(page).toHaveURL(/\/explore\?run=/);
    expect(new URL(page.url()).searchParams.get('run')).toBe(runA.id);
    // …Explore auto-expands that run (channels lazy-load as usual)…
    await expect(
      page.getByRole('treeitem', { name: /thrust \(lbf\)/ }),
    ).toBeVisible();
    // …and nothing is auto-plotted (plotting stays deliberate, US-ts.plot):
    // the stack is empty (the chips and the "plotted:" tree marker are
    // gone — a row IS the plotted surface).
    await expect(page.locator('[data-row-id]')).toHaveCount(0);
    await expect(page.locator('canvas')).toHaveCount(0);

    // Unknown run id: Explore loads normally, the parameter is ignored
    // silently (no error state for the tree).
    await page.goto('/explore?run=00000000-0000-0000-0000-000000000000');
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('[data-row-id]')).toHaveCount(0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('the plot canvas reflows with the pane on window resize (round-6 regression)', async ({
    page,
  }) => {
    // Regression for the round-6 defect ("the plot view isn't responsive to
    // window resizes"): the plot container stopped tracking the pane and
    // the canvas kept its old dimensions. The row stack's chain: the pane
    // narrows → the row's chart container (absolute inset-0, pure flex —
    // no inline pinning any more) narrows with it → uPlot's ResizeObserver
    // re-measures and setSize re-sizes the canvas. The canvas must follow
    // its container on every resize: a broken observer/reportSize path
    // leaves the canvas at its old width while the container shrinks.
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoExplore(page);
    await expandRun(page, runA.name);
    await page.getByRole('treeitem', { name: /thrust \(lbf\)/ }).focus();
    await page.keyboard.press('Enter');
    const plot = page.getByRole('region', { name: 'Plot' });
    const canvas = plot.locator('canvas').first(); // uPlot renders one
    await expect(canvas).toBeVisible();

    // The invariant: the canvas fills its row's chart container — the
    // element uPlot measures (one level above .uplot). Poll — the resize
    // path is observer + redraw.
    const measure = () =>
      page.evaluate(() => {
        const canvas = document.querySelector('[data-row-id] canvas');
        const mount = canvas?.closest('.uplot')?.parentElement;
        if (!(mount instanceof HTMLElement)) return null;
        const drawn =
          canvas instanceof HTMLCanvasElement
            ? canvas.getBoundingClientRect().width
            : -1;
        return {
          gap: Math.abs(mount.clientWidth - drawn),
          width: mount.clientWidth,
        };
      });
    const gap = async () => (await measure())?.gap ?? -1;
    const containerWidth = async () => (await measure())?.width ?? -1;
    await expect.poll(gap, { timeout: 5_000 }).toBeLessThan(2);

    // Shrink the window: the container narrows with the pane (below
    // ~1100px the inspector auto-collapses, which widens the pane — but
    // the tree-only layout is still narrower than the three-pane one) and
    // the canvas must follow.
    const wide = await containerWidth();
    await page.setViewportSize({ width: 900, height: 800 });
    await expect.poll(gap, { timeout: 5_000 }).toBeLessThan(2);
    expect(await containerWidth()).toBeLessThan(wide);

    // …and grow it back.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(gap, { timeout: 5_000 }).toBeLessThan(2);
  });

  test('snapshot mode + not-found notice pass axe WCAG 2.x AA', async ({
    page,
  }) => {
    // The not-found notice over a normal Explore session.
    await page.goto('/explore/snapshot/zzzzzzzzzz');
    await expect(page.getByRole('alert')).toContainText('Snapshot not found');
    await expectNoViolations(page, 'snapshot not-found notice');

    // Snapshot mode: a seeded baseline — chrome-free (round 6) with the
    // row stack.
    await gotoExplore(page);
    await expandRun(page, runA.name);
    await page.getByRole('treeitem', { name: /thrust \(lbf\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(rowWithLegend(page, 'thrust (lbf)')).toHaveCount(1);
    // Capture is non-mutating (the link arrives via the clipboard); open
    // the code to land in the seeded baseline.
    const snapshotUrl = await captureViaClipboard(page);
    await page.goto(snapshotUrl);
    // The seed landed (the row's legend IS the state now).
    await expect(rowWithLegend(page, 'thrust (lbf)')).toHaveCount(1, {
      timeout: 60_000,
    });
    await expect(page.locator('canvas').first()).toBeVisible();
    await expectNoViolations(page, 'snapshot mode');

    // The capture popover's open state (round 6 — it replaced the strip and
    // the rename editor as the snapshot surface).
    await captureViaClipboard(page);
    await expect(
      page.getByRole('dialog', { name: 'Snapshot captured' }),
    ).toBeVisible();
    await expectNoViolations(page, 'capture popover');
  });
});
