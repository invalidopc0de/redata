import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createRun,
  deleteRunById,
  expectNoViolations,
  gql,
  uniqueName,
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
// The upload/poll helpers mirror timeseries.spec.ts (same fixture Parquet,
// same job-settling contract); the fixture's two channels (thrust [lbf],
// ego) at 2026-12-01T00:00:00Z → 00:09:59Z drive every check.
//
// Prerequisite: a running reData instance with the snapshot GraphQL surface —
// skaffold dev (:18090) or the compose stack.

test.describe.configure({ timeout: 180_000 });

const FIXTURE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
);
const FIXTURE_BYTES = fs.readFileSync(
  path.join(FIXTURE_DIR, 'telemetry-fixture.parquet'),
);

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

async function uploadViaApi(
  request: APIRequestContext,
  runId: string,
  name: string,
  bytes: Buffer,
): Promise<void> {
  const res = await request.post(`/api/v1/runs/${runId}/timeseries`, {
    multipart: {
      file: { name, mimeType: 'application/vnd.apache.parquet', buffer: bytes },
    },
  });
  expect(
    res.ok(),
    `upload failed: HTTP ${res.status()} ${await res.text()}`,
  ).toBeTruthy();
}

async function jobState(
  request: APIRequestContext,
  runId: string,
): Promise<string> {
  const data = await gql<{
    ingestJobs: { status: string; error: string | null }[];
  }>(
    request,
    'query($runId: ID!) { ingestJobs(runId: $runId) { status error } }',
    { runId },
  );
  const jobs = data.ingestJobs;
  if (jobs.length === 0) return 'waiting';
  if (jobs.some((j) => j.status === 'RECEIVED' || j.status === 'INGESTING')) {
    return 'ingesting';
  }
  const failed = jobs.find((j) => j.status === 'FAILED');
  if (failed) return `failed: ${failed.error ?? 'unknown error'}`;
  return 'complete';
}

async function uploadAndWaitComplete(
  request: APIRequestContext,
  runId: string,
  name = 'telemetry-fixture.parquet',
): Promise<void> {
  await uploadViaApi(request, runId, name, FIXTURE_BYTES);
  await expect
    .poll(() => jobState(request, runId), {
      timeout: 120_000,
      intervals: [2000],
    })
    .toBe('complete');
}

/** Open /explore and wait for the tree. */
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

/**
 * Add runs to the explore scope through the run selector dialog: the
 * search filter matches one row per name (fixture names are
 * unique-per-suite), the checkboxes select, and one "Add N runs" click
 * commits the batch.
 */
async function scopeRuns(page: Page, names: string[]) {
  await page.getByRole('button', { name: 'Add run to explore' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (const name of names) {
    await dialog.getByLabel('Search runs').fill(name);
    const checkbox = dialog.getByRole('checkbox', { name });
    await expect(checkbox).toBeVisible();
    // NOT check()/click(): the dialog opens with a 100ms zoom-in scale,
    // and a programmatic fill→click lands inside that window — the
    // checkbox is still moving on screen (getBoundingClientRect includes
    // the transform), so the synthetic mouseup misses it and no click
    // event fires. Measured: 10/10 missed on the production bundle at
    // machine speed; 0/6 at human timing (250ms settle) with the list
    // height pinned (h-72 — a content-height list let the preview panel
    // resize the translate-centered dialog and re-center it mid-click).
    // The dispatched click travels React's synthetic-event path with no
    // coordinates and no focus side effect; toBeChecked proves the
    // dialog's own onChange ran.
    await checkbox.dispatchEvent('click');
    await expect(checkbox).toBeChecked();
  }
  await dialog
    .getByRole('button', {
      name: `Add ${names.length} run${names.length === 1 ? '' : 's'}`,
    })
    .click();
  await expect(dialog).toBeHidden();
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
    const api = await playwright.request.newContext({ baseURL });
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
    const api = await playwright.request.newContext({ baseURL });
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

    // Plot the fixture's two channels from run A (the committed triple:
    // both ids in plot order, the union range, the default buckets).
    await gotoExplore(page);
    await expandRun(page, runA.name);
    const ids = await channelIdsByName(page.request, runA.id);
    await page
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
    await page
      .getByRole('treeitem', { name: /^ego$/ })
      .getByRole('button', { name: 'Add ego to plot' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove ego from plot', exact: true }),
    ).toBeVisible();

    // The truth of what capture freezes: the last series query before the
    // click (the add path commits range/buckets only on success).
    const captured = seriesInputs[seriesInputs.length - 1];
    expect(captured.channelIds).toEqual([ids.thrust, ids.ego]);
    expect(captured.buckets).toBe(1200);
    expect(Date.parse(captured.from)).toBeLessThan(Date.parse(captured.to));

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
    await expect(
      recipient.getByRole('button', {
        name: 'Remove thrust (lbf) from plot',
      }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      recipient.getByRole('button', {
        name: 'Remove ego from plot',
        exact: true,
      }),
    ).toBeVisible();
    // Round 6: the recipient's view is INDISTINGUISHABLE from a self-built
    // session — no snapshot chrome of any kind (the URL is the only
    // provenance); the strip is gone and nothing replaced it.
    await expect(
      recipient.getByRole('group', { name: 'Snapshot' }),
    ).toHaveCount(0);
    const seeded = seededInputs[seededInputs.length - 1];
    expect(seeded.channelIds).toEqual(captured.channelIds);
    // The range round-trips through Postgres timestamptz + RFC3339
    // (millisecond rendering), so compare instants, not wire strings.
    expect(Date.parse(seeded.from)).toBe(Date.parse(captured.from));
    expect(Date.parse(seeded.to)).toBe(Date.parse(captured.to));
    expect(seeded.buckets).toBe(captured.buckets);

    // Freedom check: the seeded session is a live baseline — add a cross-run
    // channel and remove one; none of it writes back to the snapshot.
    // The recipient's scope is the captured run (the seed unions it); the
    // cross-run channel means adding run B through the dialog first (D11).
    await scopeRuns(recipient, [runB.name]);
    await expandRun(recipient, runB.name);
    await recipient
      .locator(`#group-run-${runB.id}`)
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    await expect(
      recipient.getByRole('button', {
        name: new RegExp(`Remove thrust \\(lbf\\) — ${runB.name} from plot`),
      }),
    ).toBeVisible();
    await recipient
      .getByRole('button', { name: 'Remove ego from plot', exact: true })
      .click();
    await expect(
      recipient.getByRole('button', {
        name: 'Remove ego from plot',
        exact: true,
      }),
    ).toHaveCount(0);

    // The original definition is untouched: re-opening the code in another
    // fresh context replays the captured triple, not the modified session's.
    const verifyContext = await browser.newContext();
    const verify = await verifyContext.newPage();
    const reopenedInputs = captureSeriesInputs(verify);
    await verify.goto(snapshotUrl);
    await expect(
      verify.getByRole('button', { name: 'Remove ego from plot', exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    const reopened = reopenedInputs[reopenedInputs.length - 1];
    expect(reopened.channelIds).toEqual(captured.channelIds);
    expect(Date.parse(reopened.from)).toBe(Date.parse(captured.from));
    expect(Date.parse(reopened.to)).toBe(Date.parse(captured.to));
    expect(reopened.buckets).toBe(captured.buckets);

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
    // The seed lands as ordinary chips — no snapshot chrome to wait on
    // (round 6): the cross-run thrust chip IS the seeded-state signal.
    await expect(
      branch.getByRole('button', {
        name: new RegExp(`Remove thrust \\(lbf\\) — ${runB.name} from plot`),
      }),
    ).toBeVisible({ timeout: 60_000 });
    const branchSeeded = branchInputs[branchInputs.length - 1];
    expect(branchSeeded.channelIds).toEqual([ids.thrust, idsB.thrust]);
    // The modified session's queried range (the fixture's full span — the
    // add/remove kept it) and buckets; compare instants, not wire strings.
    expect(Date.parse(branchSeeded.from)).toBe(Date.parse(captured.from));
    expect(Date.parse(branchSeeded.to)).toBe(Date.parse(captured.to));
    expect(branchSeeded.buckets).toBe(captured.buckets);

    // …and the baseline is STILL untouched after the branch: re-open the
    // original code and re-assert the original frozen triple.
    await verify.reload();
    await expect(
      verify.getByRole('button', { name: 'Remove ego from plot', exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    const reopenedAgain = reopenedInputs[reopenedInputs.length - 1];
    expect(reopenedAgain.channelIds).toEqual(captured.channelIds);
    expect(Date.parse(reopenedAgain.from)).toBe(Date.parse(captured.from));
    expect(Date.parse(reopenedAgain.to)).toBe(Date.parse(captured.to));
    expect(reopenedAgain.buckets).toBe(captured.buckets);
    await branchContext.close();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
    await context.close();
    await recipientContext.close();
    await verifyContext.close();
  });

  test('zoomed capture: queried range + zoom window on the wire; recipient opens zoomed; Reset zoom returns to the queried range', async ({
    browser,
  }) => {
    // Mark, 2026-12-06 (zoom-viewport redesign): "the query range should
    // be the same after a snapshot for the current user and even for the
    // snapshot. In addition to the query range, store the zoom timestamps
    // so that the same graph is zoomed into the same times when the user
    // shares the snapshot." — from/to are the QUERIED range; the visible
    // window rides alongside as zoomFrom/zoomTo.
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
    await page
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
    await expect
      .poll(() => seriesInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    const queried = seriesInputs[seriesInputs.length - 1];

    // dygraphs drag-select zoom (the timeseries.spec.ts Reload idiom)…
    const canvas = page
      .getByRole('region', { name: 'Plot' })
      .locator('canvas')
      .first();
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
    await page.waitForTimeout(300); // let the client-side zoom settle
    // …committed via "Reload at this range": the queried range is now W1.
    await page.getByRole('button', { name: 'Reload at this range' }).click();
    await expect
      .poll(() => seriesInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const w1 = seriesInputs[seriesInputs.length - 1];
    expect(Date.parse(w1.from)).toBeGreaterThan(Date.parse(queried.from));
    expect(Date.parse(w1.to)).toBeLessThan(Date.parse(queried.to));
    await page.waitForTimeout(300); // the rebuilt graph settles

    // A second zoom INSIDE W1: the visible window W2 is now strictly
    // inside the committed queried range — from/to must stay W1 while
    // zoomFrom/zoomTo carry W2 (the round-3 behavior froze W2 as
    // from/to; the redesign supersedes it).
    const box2 = await canvas.boundingBox();
    await page.mouse.move(
      box2!.x + box2!.width * 0.35,
      box2!.y + box2!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(
      box2!.x + box2!.width * 0.55,
      box2!.y + box2!.height * 0.5,
      {
        steps: 10,
      },
    );
    await page.mouse.up();
    await page.waitForTimeout(300);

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
    expect(frozen.buckets).toBe(queried.buckets);
    // from/to are the QUERIED range (W1) — the same instants the session
    // committed at the reload…
    expect(Date.parse(frozen.from)).toBe(Date.parse(w1.from));
    expect(Date.parse(frozen.to)).toBe(Date.parse(w1.to));
    // …and the visible window W2 rides alongside, strictly inside W1.
    expect(frozen.zoomFrom).toBeTruthy();
    expect(frozen.zoomTo).toBeTruthy();
    expect(Date.parse(frozen.zoomFrom!)).toBeGreaterThan(Date.parse(w1.from));
    expect(Date.parse(frozen.zoomTo!)).toBeLessThan(Date.parse(w1.to));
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
    await expect(
      recipient.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible({ timeout: 60_000 });
    const seeded = seededInputs[seededInputs.length - 1];
    expect(seeded.channelIds).toEqual(frozen.channelIds);
    expect(second(seeded.from)).toBe(second(w1.from));
    expect(second(seeded.to)).toBe(second(w1.to));
    expect(seeded.buckets).toBe(frozen.buckets);

    // …and opens ZOOMED to the frozen window: "Reload at this range"
    // re-queries exactly what is on screen — the request must carry the
    // echoed window (the initial viewport is the zoom window, not the
    // plain queried range).
    await recipient
      .getByRole('button', { name: 'Reload at this range' })
      .click();
    await expect
      .poll(() => seededInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const viewport = seededInputs[seededInputs.length - 1];
    expect(second(viewport.from)).toBe(second(frozen.zoomFrom!));
    expect(second(viewport.to)).toBe(second(frozen.zoomTo!));

    // Reset-zoom parity — a FRESH context (the reload above committed W2
    // as the queried range): Reset zoom returns to the data extent, which
    // for the bucketed axis is the queried range — the plot's own range —
    // the same behavior the capturing user has. The axis is floored to
    // bucket boundaries (the fixture's buckets are ≈0.5s at this
    // resolution), so the edges
    // may lag the captured queried range by up to ~2s — parity well
    // within a bucket's rounding.
    const parityContext = await browser.newContext();
    const parity = await parityContext.newPage();
    const parityInputs = captureSeriesInputs(parity);
    await parity.goto(snapshotUrl);
    await expect(
      parity.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible({ timeout: 60_000 });
    await parity.getByRole('button', { name: 'Reset zoom' }).click();
    await parity.getByRole('button', { name: 'Reload at this range' }).click();
    await expect
      .poll(() => parityInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const reset = parityInputs[parityInputs.length - 1];
    const BUCKET_TOLERANCE_MS = 2500;
    expect(
      Math.abs(Date.parse(reset.from) - Date.parse(w1.from)),
      'Reset zoom returns to the queried range (from edge, within a bucket)',
    ).toBeLessThanOrEqual(BUCKET_TOLERANCE_MS);
    expect(
      Math.abs(Date.parse(reset.to) - Date.parse(w1.to)),
      'Reset zoom returns to the queried range (to edge, within a bucket)',
    ).toBeLessThanOrEqual(BUCKET_TOLERANCE_MS);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
    await context.close();
    await recipientContext.close();
    await parityContext.close();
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
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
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
      await page
        .getByRole('treeitem', { name: /thrust \(lbf\)/ })
        .getByRole('button', { name: 'Add thrust to plot' })
        .click();
      await expect(
        page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
      ).toBeVisible();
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
        plot.getByText('Drag a channel here, or select one and press +'),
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
    // …and nothing is auto-plotted (plotting stays deliberate, US-ts.plot).
    await expect(page.getByText('plotted:')).toHaveCount(0);
    await expect(page.locator('canvas')).toHaveCount(0);

    // Unknown run id: Explore loads normally, the parameter is ignored
    // silently (no error state for the tree).
    await page.goto('/explore?run=00000000-0000-0000-0000-000000000000');
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText('plotted:')).toHaveCount(0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('the plot canvas reflows with the pane on window resize (round-6 regression)', async ({
    page,
  }) => {
    // Regression for the round-6 defect ("the plot view isn't responsive to
    // window resizes"): the two-argument graph.resize() pinned the
    // absolute-positioned plot container with inline px sizes, so the
    // container stopped tracking the pane — the ResizeObserver never fired
    // again and the canvas kept its old dimensions. The canvas must follow
    // the pane on every resize (zero-argument resize() reads the live
    // container size and never pins).
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoExplore(page);
    await expandRun(page, runA.name);
    await page
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    const plot = page.getByRole('region', { name: 'Plot' });
    const canvas = plot.locator('canvas').first(); // dygraphs renders two
    await expect(canvas).toBeVisible();

    // The invariant: the canvas fills the pane's width (dygraphs sizes to
    // its container). Poll — the resize path is observer + redraw.
    const gap = async () => {
      const pane = (await plot.boundingBox())?.width ?? -1;
      const drawn = (await canvas.boundingBox())?.width ?? -1;
      return Math.abs(pane - drawn);
    };
    await expect.poll(gap, { timeout: 5_000 }).toBeLessThan(2);

    // Shrink the window: the pane narrows and the canvas must follow.
    await page.setViewportSize({ width: 900, height: 800 });
    await expect.poll(gap, { timeout: 5_000 }).toBeLessThan(2);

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
    // plot and chips.
    await gotoExplore(page);
    await expandRun(page, runA.name);
    await page
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
    // Capture is non-mutating (the link arrives via the clipboard); open
    // the code to land in the seeded baseline.
    const snapshotUrl = await captureViaClipboard(page);
    await page.goto(snapshotUrl);
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible({ timeout: 60_000 }); // the seed landed (chips = state)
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
