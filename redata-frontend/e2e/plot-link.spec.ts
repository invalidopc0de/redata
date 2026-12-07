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
//                          branching, not-found, deleted source, rename)
// plus the axe scans the stories require (snapshot mode + not-found notice).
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
async function gotoExplore(page: Page) {
  await page.goto('/explore');
  await expect(
    page.getByRole('tree', { name: 'Runs and telemetry channels' }),
  ).toBeVisible();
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

test.describe('plot snapshots', () => {
  // Shared setup: two runs with the fixture ingested (same shape as the
  // explore suite — uploads take a few seconds each, so once per file).
  let runA: { id: string; name: string };
  let runB: { id: string; name: string };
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
  async function captureAndWaitUrl(page: Page): Promise<string> {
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
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
    await page
      .getByRole('treeitem', { name: /ego 600 rows/ })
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
    // address bar keeps showing the live page, no strip appears, and no
    // series query fires (capture is non-mutating and repeatable, Mark
    // 2026-12-06 — "it should not modify the user's current view").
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
    expect(page.getByRole('group', { name: 'Snapshot' })).toHaveCount(0); // no strip — no navigation happened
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
    await expect(
      recipient.getByRole('group', { name: 'Snapshot' }),
    ).toContainText('2 channels');
    const seeded = seededInputs[seededInputs.length - 1];
    expect(seeded.channelIds).toEqual(captured.channelIds);
    // The range round-trips through Postgres timestamptz + RFC3339
    // (millisecond rendering), so compare instants, not wire strings.
    expect(Date.parse(seeded.from)).toBe(Date.parse(captured.from));
    expect(Date.parse(seeded.to)).toBe(Date.parse(captured.to));
    expect(seeded.buckets).toBe(captured.buckets);

    // Freedom check: the seeded session is a live baseline — add a cross-run
    // channel and remove one; none of it writes back to the snapshot.
    await expandRun(recipient, runB.name);
    await recipient
      .locator(`#group-${runB.id}`)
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
    await expect(
      recipient.getByRole('group', { name: 'Snapshot' }),
    ).toBeVisible(); // the baseline's strip is untouched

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
    await expect(branch.getByRole('group', { name: 'Snapshot' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      branch.getByRole('button', {
        name: new RegExp(`Remove thrust \\(lbf\\) — ${runB.name} from plot`),
      }),
    ).toBeVisible();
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
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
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
    // bucket boundaries (bucketSec = 1s at this resolution), so the edges
    // may lag the captured queried range by up to ~2s — parity within a
    // bucket.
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
    // Never a dead end: the tree is live and plotting still works.
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    await expect(tree).toBeVisible();
    await expandRun(page, runA.name);
    await tree
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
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
      await gotoExplore(page);
      await expandRun(page, runName);
      await page
        .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
        .getByRole('button', { name: 'Add thrust to plot' })
        .click();
      await expect(
        page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
      ).toBeVisible();
      // Capture is non-mutating: the link arrives via the clipboard and
      // the page stays put — open the code explicitly to seed from it.
      const snapshotUrl = await captureAndWaitUrl(page);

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
      // The strip stays and the workspace returns to a normal, usable state.
      await expect(page.getByRole('group', { name: 'Snapshot' })).toBeVisible();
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

  test('rename journey: pencil → input → Enter persists across reload; Esc cancels', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA.name);
    await page
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
    // Capture is non-mutating (the link arrives via the clipboard); open
    // the code to land in the seeded baseline the rename journey needs.
    const snapshotUrl = await captureAndWaitUrl(page);
    await page.goto(snapshotUrl);

    const strip = page.getByRole('group', { name: 'Snapshot' });
    await expect(strip).toContainText('unnamed');

    // Esc cancels: the editor closes, focus returns to the pencil, nothing saved.
    await strip.getByRole('button', { name: 'Rename snapshot' }).click();
    const input = page.getByRole('textbox', { name: 'Snapshot name' });
    await expect(input).toBeFocused();
    await input.fill('throwaway');
    await page.keyboard.press('Escape');
    await expect(input).toHaveCount(0);
    await expect(strip).toContainText('unnamed');
    await expect(
      strip.getByRole('button', { name: 'Rename snapshot' }),
    ).toBeFocused();

    // Enter saves via renamePlotSnapshot; the strip updates…
    await strip.getByRole('button', { name: 'Rename snapshot' }).click();
    const editor = page.getByRole('textbox', { name: 'Snapshot name' });
    await expect(editor).toBeFocused();
    await editor.fill('review deck v2');
    await page.keyboard.press('Enter');
    await expect(strip).toContainText('review deck v2');

    // …and persists across a reload (the name is the mutable field; the
    // plot content re-seeds from the code as captured).
    await page.reload();
    await expect(page.getByRole('group', { name: 'Snapshot' })).toContainText(
      'review deck v2',
    );
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible({ timeout: 60_000 });

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('?run= deep-link: the RunInfo link opens Explore with the run expanded; unknown id ignored', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto(`/run/${runA.id}`);
    const telemetry = page.getByRole('region', { name: 'Telemetry' });
    await telemetry.waitFor();
    await telemetry
      .getByRole('link', { name: 'Explore these channels' })
      .click();

    // The link carries the run as an entry hint…
    await expect(page).toHaveURL(/\/explore\?run=/);
    expect(new URL(page.url()).searchParams.get('run')).toBe(runA.id);
    // …Explore auto-expands that run (channels lazy-load as usual)…
    await expect(
      page.getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ }),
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

  test('snapshot mode + not-found notice pass axe WCAG 2.x AA', async ({
    page,
  }) => {
    // The not-found notice over a normal Explore session.
    await page.goto('/explore/snapshot/zzzzzzzzzz');
    await expect(page.getByRole('alert')).toContainText('Snapshot not found');
    await expectNoViolations(page, 'snapshot not-found notice');

    // Snapshot mode: a seeded baseline with the strip, plot, and chips.
    await gotoExplore(page);
    await expandRun(page, runA.name);
    await page
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
      .getByRole('button', { name: 'Add thrust to plot' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();
    // Capture is non-mutating (the link arrives via the clipboard); open
    // the code to land in the seeded baseline.
    const snapshotUrl = await captureAndWaitUrl(page);
    await page.goto(snapshotUrl);
    await expect(page.getByRole('group', { name: 'Snapshot' })).toBeVisible();
    await expect(page.locator('canvas').first()).toBeVisible();
    await expectNoViolations(page, 'snapshot mode');

    // The rename editor's open state (inline input replacing the label).
    await page.getByRole('button', { name: 'Rename snapshot' }).click();
    await expect(
      page.getByRole('textbox', { name: 'Snapshot name' }),
    ).toBeFocused();
    await expectNoViolations(page, 'snapshot rename editor');
  });
});
