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

// Covers the timeseries UI stories of docs/user-stories.md:
//   US-ts.upload / US-ts.jobs / US-ts.channels  (RunInfo Telemetry section)
//   US-ts.browse-channels / US-ts.inspect / US-ts.plot / US-ts.series  (/explore)
//
// Driven by the committed fixture Parquets in fixtures/:
//   telemetry-fixture.parquet — `timestamp` + `thrust [lbf]` + `ego`,
//     600 rows at 1s intervals, 2026-12-01T00:00:00Z → 00:09:59Z
//     (regenerate: see the generator notes in the slice's CDR record)
//   no-time-column.parquet — valid wide Parquet with no timestamp column;
//     ingest must fail loudly (D6 time-column resolution).
//
// Prerequisite: a running reData instance with timeseries configured — the
// skaffold dev environment (`skaffold run` + the :18090 port-forward) or the
// compose stack. A metadata-only server fails these tests at the first upload.

// Uploads + ingest polling need more than the 30s default (the lakehouse
// pipeline takes a few seconds per job; the shared explore setup uploads
// twice in beforeAll).
test.describe.configure({ timeout: 180_000 });

const FIXTURE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
);
const FIXTURE_PATH = path.join(FIXTURE_DIR, 'telemetry-fixture.parquet');
const FIXTURE_BYTES = fs.readFileSync(FIXTURE_PATH);
const NO_TIME_BYTES = fs.readFileSync(
  path.join(FIXTURE_DIR, 'no-time-column.parquet'),
);

/** The fixture's UTC time range, as the UI renders it. */
const TS_RANGE_TEXT = '00:00:00 → 00:09:59 UTC';

/** Upload bytes to a run through the REST endpoint and wait for the job. */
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

/** Poll the job list: 'waiting' / 'ingesting' / 'complete' / 'failed: <err>'. */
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

/** Upload + wait for the job to reach COMPLETE (the happy path). */
async function uploadAndWaitComplete(
  request: APIRequestContext,
  runId: string,
  name = 'telemetry-fixture.parquet',
  bytes: Buffer = FIXTURE_BYTES,
): Promise<void> {
  await uploadViaApi(request, runId, name, bytes);
  await expect
    .poll(() => jobState(request, runId), {
      timeout: 120_000,
      intervals: [2000],
    })
    .toBe('complete');
}

// --- RunInfo Telemetry -------------------------------------------------------

test.describe('RunInfo telemetry', () => {
  test('upload dialog: focus, native validation, Esc, in-dialog error keeps the file', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const runName = uniqueName('e2e upload');
    const runId = await createRun(page.request, runName);
    try {
      await page.goto(`/run/${runId}`);
      const telemetry = page.getByRole('region', { name: 'Telemetry' });

      // Empty state: dim hint + the same dialog (US-ts.upload AC).
      await expect(telemetry.getByText('No telemetry yet.')).toBeVisible();
      await telemetry.getByRole('button', { name: 'Upload telemetry' }).click();
      const dialog = page.getByRole('dialog', { name: 'Upload telemetry' });
      await expect(dialog).toBeVisible();
      // Focus starts on the file input.
      await expect(dialog.getByLabel('File')).toBeFocused();

      // No file → native validation blocks and focuses the input; dialog stays.
      await dialog.getByRole('button', { name: 'Upload' }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('File')).toBeFocused();

      // The override field's hint is programmatically associated.
      await expect(dialog.getByLabel('Time column override')).toHaveAttribute(
        'aria-describedby',
        'upload-time-column-hint',
      );

      // Esc closes when not uploading; nothing is sent.
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      // A non-Parquet file fails with the server's reason INSIDE the dialog;
      // the dialog stays open and the selection is preserved for retry.
      await page
        .getByRole('button', { name: 'Upload telemetry' })
        .first()
        .click();
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('File').setInputFiles({
        name: 'not-parquet.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('this is not parquet'),
      });
      await dialog.getByRole('button', { name: 'Upload' }).click();
      await expect(dialog.getByRole('alert')).toContainText(
        'not a parquet file',
      );
      await expect(dialog).toBeVisible();
      const fileCount = await dialog
        .getByLabel('File')
        .evaluate((el) => (el as HTMLInputElement).files?.length ?? 0);
      expect(fileCount, 'the selected file must be preserved for retry').toBe(
        1,
      );

      // Cancel closes without sending.
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();

      // The rejected upload created no job.
      const jobs = await gql<{ ingestJobs: unknown[] }>(
        page.request,
        'query($runId: ID!) { ingestJobs(runId: $runId) { id } }',
        { runId },
      );
      expect(jobs.ingestJobs).toHaveLength(0);
    } finally {
      await deleteRunById(page.request, runId);
      // The one expected network error: the deliberate non-Parquet upload
      // (400), whose reason renders inside the dialog. Other failures stay
      // gated.
      const unexpected = consoleErrors.filter(
        (e) => !e.includes('status of 400'),
      );
      expect(unexpected, `console errors: ${unexpected.join(' | ')}`).toEqual(
        [],
      );
    }
  });

  test('upload fixture through the dialog: job settles, channels table, explore link', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const runName = uniqueName('e2e telemetry');
    const runId = await createRun(page.request, runName);
    try {
      await page.goto(`/run/${runId}`);

      // Track ingestJobs requests: polling must run while jobs are unsettled
      // and STOP once they settle (no idle traffic — US-ts.jobs AC).
      let jobRequests = 0;
      page.on('request', (req) => {
        if (
          req.url().includes('/query') &&
          (req.postData() ?? '').includes('ingestJobs')
        ) {
          jobRequests += 1;
        }
      });

      await page
        .getByRole('button', { name: 'Upload telemetry' })
        .first()
        .click();
      const dialog = page.getByRole('dialog', { name: 'Upload telemetry' });
      await dialog.getByLabel('File').setInputFiles(FIXTURE_PATH);
      await dialog.getByRole('button', { name: 'Upload' }).click();
      // 202 → the dialog closes and the job appears in the list.
      await expect(dialog).toBeHidden();

      const jobsRegion = page.getByRole('region', { name: 'Ingest jobs' });
      const jobRow = jobsRegion
        .getByRole('row')
        .filter({ hasText: 'telemetry-fixture.parquet' });
      await expect(jobRow).toBeVisible();
      // The pipeline can settle before the first 2s poll tick (warm Trino +
      // a 15 KB fixture), in which case polling correctly never starts —
      // the guaranteed floor is the mount fetch + the post-upload refetch.
      // The quiet window below is the strict "no idle traffic" contract.
      await expect(jobRow).toContainText('COMPLETE', { timeout: 120_000 });
      await expect(jobRow).toContainText('14.8 KB'); // 15186 bytes, human-sized
      await expect(jobRow).toContainText('timestamp'); // Detail: the time column
      expect(jobRequests).toBeGreaterThanOrEqual(2);

      // Channels table refreshes when the job completes (piggyback).
      const channelsRegion = page.getByRole('region', {
        name: 'Ingested channels',
      });
      const thrustRow = channelsRegion
        .getByRole('row')
        .filter({ hasText: 'thrust' });
      await expect(thrustRow).toContainText('lbf');
      await expect(thrustRow).toContainText('600');
      await expect(thrustRow).toContainText(TS_RANGE_TEXT);
      const egoRow = channelsRegion.getByRole('row').filter({ hasText: 'ego' });
      await expect(egoRow).toContainText('—'); // no unit

      // Polling stops once everything settles: quiet for >2 intervals.
      const countAtSettle = jobRequests;
      await page.waitForTimeout(5000);
      expect(jobRequests, 'no idle ingestJobs traffic after settle').toBe(
        countAtSettle,
      );

      // "Explore these channels" jumps to plotting with the run as the
      // entry hint (?run= — the plot-link RunInfo deep-link; Explore
      // auto-expands it, nothing is auto-plotted).
      await page.getByRole('link', { name: 'Explore these channels' }).click();
      const exploreUrl = new URL(page.url());
      expect(exploreUrl.pathname).toBe('/explore');
      expect(exploreUrl.searchParams.get('run')).toBe(runId);
      await expect(
        page.getByRole('tree', { name: 'Runs and telemetry channels' }),
      ).toBeVisible();
    } finally {
      await deleteRunById(page.request, runId);
      expect(
        consoleErrors,
        `console errors: ${consoleErrors.join(' | ')}`,
      ).toEqual([]);
    }
  });

  test('a FAILED job shows the server error and the retry hint', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const runName = uniqueName('e2e failed job');
    const runId = await createRun(page.request, runName);
    try {
      // A valid Parquet with no timestamp column: discovery must fail (D6).
      await uploadViaApi(
        page.request,
        runId,
        'no-time-column.parquet',
        NO_TIME_BYTES,
      );
      await expect
        .poll(() => jobState(page.request, runId), {
          timeout: 60_000,
          intervals: [1500],
        })
        .toMatch(/^failed: .*no timestamp column/);

      await page.goto(`/run/${runId}`);
      const jobsRegion = page.getByRole('region', { name: 'Ingest jobs' });
      const jobRow = jobsRegion
        .getByRole('row')
        .filter({ hasText: 'no-time-column.parquet' });
      await expect(jobRow).toBeVisible();
      await expect(jobRow).toContainText('FAILED');
      // The server's error text (full text in the DOM, title for hover) and
      // the D8/D11 retry note (US-ts.jobs AC).
      await expect(jobRow).toContainText('no timestamp column');
      await expect(jobRow.locator('span[title]')).toHaveAttribute(
        'title',
        /no timestamp column/,
      );
      await expect(jobRow).toContainText('Re-upload the file to retry.');

      // No channels ingested → no channels table, no explore link.
      await expect(
        page.getByRole('region', { name: 'Ingested channels' }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('link', { name: 'Explore these channels' }),
      ).toHaveCount(0);
    } finally {
      await deleteRunById(page.request, runId);
      expect(
        consoleErrors,
        `console errors: ${consoleErrors.join(' | ')}`,
      ).toEqual([]);
    }
  });
});

// --- Explore ------------------------------------------------------------------

test.describe('explore', () => {
  // Shared setup: two runs with the fixture ingested (read-only usage —
  // the explore tests never mutate them). Uploads take a few seconds each,
  // so they run once per file, not per test.
  let runA: { id: string; name: string };
  let runB: { id: string; name: string };
  const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL });
    try {
      const nameA = uniqueName('e2e explore A');
      const nameB = uniqueName('e2e explore B');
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
      // Note: the runs' Iceberg data is orphaned by the run deletion (no
      // GC in this slice) — acceptable for a dev lakehouse.
    } finally {
      await api.dispose();
    }
  });

  /** Open /explore and wait for the tree. */
  async function gotoExplore(page: Page) {
    await page.goto('/explore');
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
  }

  test('tree: lazy channels, filter, selection never plots', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });

    // Run nodes are listed; channels are NOT fetched until expand.
    await expect(tree.getByRole('treeitem', { name: runA.name })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: runB.name })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /thrust/ })).toHaveCount(0);

    // Expand run A → channels with name, unit, row count.
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();
    const thrustItem = tree.getByRole('treeitem', {
      name: /thrust \(lbf\) 600 rows/,
    });
    await expect(thrustItem).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /ego 600 rows/ }),
    ).toBeVisible();
    // Run B stays collapsed (lazy per run).
    await expect(
      tree
        .getByRole('treeitem', { name: runB.name })
        .getByRole('button', { name: /Expand/ }),
    ).toBeVisible();

    // Filter: case-insensitive substring over loaded nodes.
    const filter = page.getByRole('searchbox', {
      name: 'Filter runs and channels',
    });
    await filter.fill('THRUST');
    await expect(tree.getByRole('treeitem', { name: /thrust/ })).toHaveCount(1);
    await expect(tree.getByRole('treeitem', { name: runA.name })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /ego/ })).toHaveCount(0);
    await filter.fill('zzz-no-match');
    await expect(tree.getByText('No matches.')).toBeVisible();
    await filter.fill('');

    // Selecting a channel updates the inspector — and does NOTHING else.
    await thrustItem.click();
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await expect(
      inspector.getByRole('heading', { name: /thrust/ }),
    ).toBeVisible();
    await expect(inspector).toContainText('thrust [lbf]'); // source column
    await expect(
      inspector.getByRole('button', { name: 'Add to plot' }),
    ).toBeVisible();
    // The accident guard: selection alone never plots.
    await expect(page.getByText('plotted:')).toHaveCount(0);
    await expect(page.locator('canvas')).toHaveCount(0);

    // Selecting a run shows its metadata + telemetry summary + link.
    await tree.getByRole('treeitem', { name: runA.name }).click();
    await expect(
      inspector.getByRole('heading', { name: runA.name }),
    ).toBeVisible();
    await expect(inspector).toContainText('No system');
    await expect(inspector).toContainText('2 channels');
    await expect(inspector).toContainText(TS_RANGE_TEXT);
    await expect(inspector).toContainText('latest ingest: COMPLETE');
    await expect(
      inspector.getByRole('link', { name: 'Open run page' }),
    ).toHaveAttribute('href', `/run/${runA.id}`);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('plot: keyboard path, node +, inspector button, cross-run, announcements', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    const plot = page.getByRole('region', { name: 'Plot' });
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    const status = page.getByRole('status');

    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();

    // Keyboard path (the contract): focus the channel node, press Enter.
    const thrustItem = tree.getByRole('treeitem', {
      name: /thrust \(lbf\) 600 rows/,
    });
    await thrustItem.focus();
    await expect(thrustItem).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      plot.getByRole('button', {
        name: 'Remove thrust (lbf) from plot',
        exact: true,
      }),
    ).toBeVisible();
    // dygraphs v2 uses two canvases natively (overlay + plot area).
    await expect(plot.locator('canvas').first()).toBeVisible();
    await expect(status).toContainText('Added thrust to plot');

    // The node's + button adds another channel.
    const egoItem = tree.getByRole('treeitem', { name: /ego 600 rows/ });
    await egoItem.getByRole('button', { name: 'Add ego to plot' }).click();
    await expect(
      plot.getByRole('button', { name: 'Remove ego from plot', exact: true }),
    ).toBeVisible();

    // Cross-run add: run B's thrust joins the same plot (labels disambiguate
    // with the run name once the base label collides). The runs list order is
    // server-defined, so scope through each run's group instead of nth().
    await tree
      .getByRole('treeitem', { name: runB.name })
      .getByRole('button', { name: `Expand ${runB.name}` })
      .click();
    const runBThrust = page
      .locator(`#group-${runB.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ });
    await runBThrust.click();
    await expect(
      inspector.getByRole('button', { name: 'Add to plot' }),
    ).toBeVisible();
    await inspector.getByRole('button', { name: 'Add to plot' }).click();
    await expect(
      plot.getByRole('button', {
        name: new RegExp(`Remove thrust \\(lbf\\) — ${runB.name} from plot`),
      }),
    ).toBeVisible();

    // The inspector flips to Plotted / Remove for the selected channel.
    await page
      .locator(`#group-${runA.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
      .click();
    await expect(inspector.getByText('Plotted')).toBeVisible();
    await inspector.getByRole('button', { name: 'Remove from plot' }).click();
    // Removal proves on the tree markers, not chip labels: with only one
    // thrust plotted the cross-run collision suffix disappears, so B-thrust's
    // chip would carry the plain "thrust (lbf)" label and chip names can't
    // disambiguate. A-thrust's row regains its + button; B-thrust's row
    // keeps the plotted marker.
    await expect(
      page
        .locator(`#group-${runA.id}`)
        .getByRole('button', { name: 'Add thrust to plot' }),
    ).toBeVisible();
    await expect(
      page.locator(`#group-${runB.id}`).getByText('plotted'),
    ).toBeAttached();
    await expect(
      plot.getByRole('button', { name: 'Remove ego from plot', exact: true }),
    ).toBeVisible();
    await expect(
      inspector.getByRole('button', { name: 'Add to plot' }),
    ).toBeVisible();
    await expect(status).toContainText('Removed thrust from plot');

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('series: zoom re-query at the visible range; chip remove', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);

    // Capture every series query (from/to) BEFORE adding anything.
    const seriesQueries: { from: string; to: string }[] = [];
    page.on('request', (req) => {
      const body = req.postData();
      if (!body?.includes('series(input')) return;
      try {
        const parsed = JSON.parse(body) as {
          variables?: { input?: { from?: string; to?: string } };
        };
        const input = parsed.variables?.input;
        if (input?.from && input?.to) {
          seriesQueries.push({ from: input.from, to: input.to });
        }
      } catch {
        // Not a parseable GraphQL body — ignore.
      }
    });

    await gotoExplore(page);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    const plot = page.getByRole('region', { name: 'Plot' });
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();
    await tree
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
      .focus();
    await page.keyboard.press('Enter');
    // dygraphs v2 uses two canvases natively (overlay + plot area).
    const canvas = plot.locator('canvas').first();
    await expect(canvas).toBeVisible();
    await expect
      .poll(() => seriesQueries.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    const fullRange = seriesQueries[0];
    expect(Date.parse(fullRange.from)).toBeLessThan(Date.parse(fullRange.to));

    // dygraphs drag-select zoom (pointer path over the canvas).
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

    // "Reload at this range" re-queries at the visible x-range — strictly
    // inside the full range (server-side re-downsample, REQ-ts.plot-query).
    await plot.getByRole('button', { name: 'Reload at this range' }).click();
    await expect
      .poll(() => seriesQueries.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const zoomed = seriesQueries[seriesQueries.length - 1];
    expect(Date.parse(zoomed.from)).toBeGreaterThan(Date.parse(fullRange.from));
    expect(Date.parse(zoomed.to)).toBeLessThan(Date.parse(fullRange.to));

    // The chart survived the re-query.
    await expect(canvas).toBeVisible();

    // Reset zoom returns to the queried range (client-side only).
    await plot.getByRole('button', { name: 'Reset zoom' }).click();

    // Chip remove flips the plot back to its empty state.
    await plot
      .getByRole('button', {
        name: 'Remove thrust (lbf) from plot',
        exact: true,
      })
      .click();
    await expect(
      plot.getByRole('button', {
        name: 'Remove thrust (lbf) from plot',
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      plot.getByText('Drag a channel here, or select one and press +'),
    ).toBeVisible();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('splitters: keyboard resize, clamps, persistence; pointer drag', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);

    const treeSplitter = page.getByRole('separator', {
      name: 'Channel tree width',
    });
    const before = Number(await treeSplitter.getAttribute('aria-valuenow'));
    await treeSplitter.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    const shrunk = Number(await treeSplitter.getAttribute('aria-valuenow'));
    expect(shrunk).toBe(before - 32); // 16px steps

    // The panel follows the separator.
    const treePanel = page.getByRole('region', { name: 'Channel tree' });
    const panelBox = await treePanel.boundingBox();
    expect(Math.round(panelBox!.width)).toBe(shrunk);

    // Home/End snap to the clamps.
    await page.keyboard.press('Home');
    await expect(treeSplitter).toHaveAttribute('aria-valuenow', '200');
    await page.keyboard.press('End');
    await expect(treeSplitter).toHaveAttribute('aria-valuenow', '500');

    // Persistence across visits.
    await page.reload();
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    await expect(
      page.getByRole('separator', { name: 'Channel tree width' }),
    ).toHaveAttribute('aria-valuenow', '500');

    // Pointer drag (best-effort companion to the keyboard contract).
    const splitter = page.getByRole('separator', {
      name: 'Channel tree width',
    });
    const box = await splitter.boundingBox();
    const dragged = Number(await splitter.getAttribute('aria-valuenow'));
    await page.mouse.move(box!.x + 0.5, box!.y + 200);
    await page.mouse.down();
    await page.mouse.move(box!.x - 60, box!.y + 200, { steps: 6 });
    await page.mouse.up();
    const afterDrag = Number(await splitter.getAttribute('aria-valuenow'));
    expect(afterDrag).toBeLessThan(dragged); // dragging left narrows the tree
    expect(afterDrag).toBeGreaterThanOrEqual(200);

    // Inspector splitter: same rules, its own clamps (240–600).
    const inspSplitter = page.getByRole('separator', {
      name: 'Inspector width',
    });
    await inspSplitter.focus();
    await page.keyboard.press('ArrowLeft'); // widens the right-hand panel
    const inspAfter = Number(await inspSplitter.getAttribute('aria-valuenow'));
    expect(inspAfter).toBe(316); // 300 default + 16
    await page.keyboard.press('Home');
    await expect(inspSplitter).toHaveAttribute('aria-valuenow', '240');

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('inspector: collapse, re-open, auto-collapse on narrow viewports', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await expect(inspector).toBeVisible();

    await inspector.getByRole('button', { name: 'Collapse inspector' }).click();
    await expect(inspector).toBeHidden();
    const openButton = page.getByRole('button', { name: 'Open inspector' });
    await expect(openButton).toBeVisible();
    await openButton.click();
    await expect(inspector).toBeVisible();

    // Auto-collapse below ~1100px viewport (US-ts.inspect).
    await page.setViewportSize({ width: 1000, height: 720 });
    await expect(inspector).toBeHidden();
    // Wide again: stays collapsed (re-opening is manual).
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(inspector).toBeHidden();
    await page.getByRole('button', { name: 'Open inspector' }).click();
    await expect(inspector).toBeVisible();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('dragging a channel grip onto the plot adds it (pointer path)', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    const plot = page.getByRole('region', { name: 'Plot' });
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();

    const grip = tree
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ })
      .getByRole('button', { name: 'Drag thrust to plot' });
    const gripBox = await grip.boundingBox();
    const plotBox = await plot.boundingBox();
    expect(gripBox).not.toBeNull();
    expect(plotBox).not.toBeNull();

    await page.mouse.move(
      gripBox!.x + gripBox!.width / 2,
      gripBox!.y + gripBox!.height / 2,
    );
    await page.mouse.down();
    // ≥4px: the drag becomes active and the plot panel highlights as the
    // drop target.
    await page.mouse.move(gripBox!.x + 20, gripBox!.y + gripBox!.height / 2, {
      steps: 3,
    });
    await expect(plot).toHaveAttribute('data-dropping', /target|over/);
    // Hovering the plot panel strengthens the highlight.
    await page.mouse.move(
      plotBox!.x + plotBox!.width / 2,
      plotBox!.y + plotBox!.height / 2,
      {
        steps: 8,
      },
    );
    await expect(plot).toHaveAttribute('data-dropping', 'over');
    await page.mouse.up();

    await expect(
      plot.getByRole('button', {
        name: 'Remove thrust (lbf) from plot',
        exact: true,
      }),
    ).toBeVisible();
    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // R-4 (review round 1 regression): a failed series query must not leave
  // the plot in a dead-end state — a failed add stays retryable (no chip,
  // but the add path still works), and a failed remove rolls back (the
  // chip survives and its remove button still works). Injected failures
  // produce console resource errors by design, so this test does not run
  // the console-error watcher (every other test does).
  test('plot: failed add/remove recover — no dead ends', async ({ page }) => {
    await gotoExplore(page);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    const plot = page.getByRole('region', { name: 'Plot' });
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();

    // Fail every series query; other queries fall through to the network.
    const failSeries = async () => {
      await page.route('**/query', async (route) => {
        const body = route.request().postData() ?? '';
        if (body.includes('series(input')) {
          await route.fulfill({ status: 500, body: 'injected failure' });
          return;
        }
        await route.fallback();
      });
    };
    const addChannel = async (nameRegex: RegExp) => {
      await tree.getByRole('treeitem', { name: nameRegex }).focus();
      await page.keyboard.press('Enter');
    };
    const removeThrust = () =>
      plot
        .getByRole('button', {
          name: 'Remove thrust (lbf) from plot',
          exact: true,
        })
        .click();

    // (a) A failed add shows the error callout, plots no chip, and leaves
    // the add path operable: with the failure lifted, the same add works.
    await failSeries();
    await addChannel(/thrust \(lbf\) 600 rows/);
    await expect(plot.getByRole('alert')).toBeVisible();
    await expect(
      plot.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toHaveCount(0);

    await page.unroute('**/query');
    await addChannel(/thrust \(lbf\) 600 rows/);
    await expect(
      plot.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toBeVisible();

    // Plot a second channel so the remove path re-queries (removing the
    // last channel needs no query and cannot fail).
    await addChannel(/ego 600 rows/);
    await expect(
      plot.getByRole('button', { name: 'Remove ego from plot' }),
    ).toBeVisible();

    // (b) A failed remove rolls back: the error callout shows, the chip
    // survives, and its remove button still works.
    await failSeries();
    await removeThrust();
    await expect(plot.getByRole('alert')).toBeVisible();
    await expect(
      plot.getByRole('button', {
        name: 'Remove thrust (lbf) from plot',
        exact: true,
      }),
    ).toBeVisible();

    // Retry once the failure is lifted: thrust leaves, ego stays.
    await page.unroute('**/query');
    await removeThrust();
    await expect(
      plot.getByRole('button', { name: 'Remove thrust (lbf) from plot' }),
    ).toHaveCount(0);
    await expect(
      plot.getByRole('button', { name: 'Remove ego from plot' }),
    ).toBeVisible();
  });

  test('explore + RunInfo telemetry pass axe WCAG 2.x AA', async ({ page }) => {
    await gotoExplore(page);
    await expectNoViolations(page, 'explore idle');

    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();
    await tree.getByRole('treeitem', { name: runA.name }).click();
    await expectNoViolations(page, 'explore tree open, run selected');

    const runAThrust = page
      .locator(`#group-${runA.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\) 600 rows/ });
    await runAThrust.click();
    await expectNoViolations(page, 'explore channel selected');

    await runAThrust.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('region', { name: 'Plot' }).getByRole('button', {
        name: 'Remove thrust (lbf) from plot',
        exact: true,
      }),
    ).toBeVisible();
    await expectNoViolations(page, 'explore plotted');

    await page
      .getByRole('complementary', { name: 'Inspector' })
      .getByRole('button', { name: 'Collapse inspector' })
      .click();
    await expectNoViolations(page, 'explore inspector collapsed');

    await page.goto(`/run/${runA.id}`);
    await page.getByRole('region', { name: 'Telemetry' }).waitFor();
    await expectNoViolations(page, 'run info telemetry');
  });
});
