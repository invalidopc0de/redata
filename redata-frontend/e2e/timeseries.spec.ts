import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AUTH_STATE,
  FIXTURE_DIR,
  createRun,
  deleteRunById,
  expectNoViolations,
  firstRowPlotWidth,
  gql,
  jobState,
  rowWithLegend,
  scopeRuns,
  uniqueName,
  uploadAndWaitComplete,
  uploadViaApi,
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

const FIXTURE_PATH = path.join(FIXTURE_DIR, 'telemetry-fixture.parquet');
const NO_TIME_BYTES = fs.readFileSync(
  path.join(FIXTURE_DIR, 'no-time-column.parquet'),
);

/** The fixture's UTC time range, as the UI renders it. */
const TS_RANGE_TEXT = '00:00:00 → 00:09:59 UTC';

/**
 * Lit-pixel count of the row whose legend carries `label` — the trace's
 * pixel footprint. Reads the row's uPlot canvas and counts pixels right of
 * the y-axis band whose alpha-weighted luminance clears the gridline floor
 * (gridlines sit at ~25; a drawn trace and its dots are far above). A dead
 * lane — grid and y-axis but no trace — reads near zero, so this is the
 * regression probe for "the row still draws its data".
 */
async function rowTraceLitPixels(page: Page, label: string): Promise<number> {
  return page.evaluate((text) => {
    const row = [...document.querySelectorAll('[data-row-id]')].find((el) =>
      (el.textContent ?? '').includes(text),
    );
    const canvas = row?.querySelector('canvas');
    if (!canvas) return 0;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 0;
    const { width: w, height: h } = canvas;
    const img = ctx.getImageData(0, 0, w, h).data;
    const dpr = window.devicePixelRatio || 1;
    const x0 = Math.floor(70 * dpr);
    let lit = 0;
    for (let y = 0; y < h; y++) {
      for (let x = x0; x < w; x++) {
        const i = (y * w + x) * 4;
        const a = img[i + 3] / 255;
        if (a === 0) continue;
        const lum =
          (0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2]) * a;
        if (lum > 50) lit++;
      }
    }
    return lit;
  }, label);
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

  test('upload fixture through the dialog: job settles into Ingested, explore jump lands on the channels', async ({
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
      // 202 → the dialog closes and the job appears in a column.
      await expect(dialog).toBeHidden();

      // The jobs list is three status columns (demo pass, D12): a job's
      // column IS its state — there is no status cell any more. The item
      // carries the filename and the human size; the settle wait is the
      // time column's text appearing (COMPLETE items render "time <code>…",
      // INGESTING items render a spinner instead). The pipeline can settle
      // before the first 2s poll tick (warm Trino + a 15 KB fixture), in
      // which case polling correctly never starts — the guaranteed floor
      // is the mount fetch + the post-upload refetch; the quiet window
      // below is the strict "no idle traffic" contract.
      const jobItem = page
        .getByRole('listitem')
        .filter({ hasText: 'telemetry-fixture.parquet' });
      await expect(jobItem).toBeVisible();
      await expect(jobItem).toContainText('14.8 KB'); // 15186 bytes, human-sized
      await expect(jobItem).toContainText('timestamp', { timeout: 120_000 });
      // Settled jobs live in the Ingested column.
      await expect(
        page
          .locator('#jobs-ingested-list')
          .getByRole('listitem')
          .filter({ hasText: 'telemetry-fixture.parquet' }),
      ).toBeVisible();
      expect(jobRequests).toBeGreaterThanOrEqual(2);

      // Polling stops once everything settles: quiet for >2 intervals.
      const countAtSettle = jobRequests;
      await page.waitForTimeout(5000);
      expect(jobRequests, 'no idle ingestJobs traffic after settle').toBe(
        countAtSettle,
      );

      // "Explore channels" (the header jump — top-of-page, always
      // available since the demo pass) lands on Explore scoped to the run:
      // it auto-expands, and the ingested fixture's channels lazy-load —
      // the tree IS the channel catalog now (the flat "Ingested channels"
      // table is gone).
      await page.getByRole('link', { name: 'Explore channels' }).click();
      const exploreUrl = new URL(page.url());
      expect(exploreUrl.pathname).toBe('/explore');
      expect(exploreUrl.searchParams.get('run')).toBe(runId);
      await expect(
        page.getByRole('tree', { name: 'Runs and telemetry channels' }),
      ).toBeVisible();
      await expect(
        page.getByRole('treeitem', { name: /thrust \(lbf\)/ }),
      ).toBeVisible({ timeout: 30_000 });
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
      // FAILED jobs surface in the destructive strip above the columns
      // (demo pass, D12): filename + the server's error text (full text in
      // the DOM, title for hover) + the retry note (US-ts.jobs AC).
      const failedItem = page
        .getByRole('listitem')
        .filter({ hasText: 'no-time-column.parquet' });
      await expect(failedItem).toBeVisible();
      await expect(failedItem).toContainText('no timestamp column');
      await expect(failedItem).toHaveAttribute('title', /no timestamp column/);
      await expect(failedItem).toContainText('re-upload the file to retry');

      // The channels table is gone and the explore jump is ALWAYS
      // available now (header, top-of-page — D12): with nothing ingested
      // it still works, landing on the run with an empty catalog.
      await page.getByRole('link', { name: 'Explore channels' }).click();
      await expect(
        page.getByRole('tree', { name: 'Runs and telemetry channels' }),
      ).toBeVisible();
      await expect(
        page.getByRole('treeitem', { name: 'no channels' }),
      ).toBeVisible({ timeout: 30_000 });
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
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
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
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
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
  /**
   * Explore with the fixture runs in scope. D11: a bare /explore starts
   * EMPTY — the runs are added through the real "+" dialog (the only
   * page-level entry besides ?run=), so every test starts from the state
   * the feature documents: runs in the tree, channels lazy (collapsed).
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

    // Expand run A → channels labelled name + unit (the row count left the
    // tree in the stream-hierarchy slice, D7 — Explore is the channel
    // browser now, not a stats table).
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();
    const thrustItem = tree.getByRole('treeitem', {
      name: /thrust \(lbf\)/,
    });
    await expect(thrustItem).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^ego$/ }),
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
    // The notice renders beside the (now empty) tree element — a tree whose
    // only children are plain text violates aria-required-children; the
    // role="tree" element holds real rows only.
    await expect(page.getByText('No matches.')).toBeVisible();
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
    // The accident guard: selection alone never plots. The chips and the
    // tree's "plotted:" marker are gone with the flat plot — a ROW is the
    // plotted surface, so the guard reads as "the stack is still empty".
    await expect(page.locator('[data-row-id]')).toHaveCount(0);
    await expect(page.locator('canvas')).toHaveCount(0);
    await expect(
      page.getByText('Drag a channel here, or focus one in the tree'),
    ).toBeVisible();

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

  test('plot: keyboard path, inspector add/remove, cross-run, announcements', async ({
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

    // Keyboard path (the contract): focus the channel node, press Enter —
    // the channel starts its own row. The tree's per-row "+" button is
    // gone with the chips; Enter (and Space, native-button parity) are
    // the tree's add paths, the drag and the inspector the others.
    const thrustItem = tree.getByRole('treeitem', {
      name: /thrust \(lbf\)/,
    });
    await thrustItem.focus();
    await expect(thrustItem).toBeFocused();
    await page.keyboard.press('Enter');
    const thrustRow = rowWithLegend(plot, 'thrust (lbf)');
    await expect(thrustRow).toHaveCount(1);
    await expect(thrustRow).toBeVisible();
    // The row's chart mounts (uPlot renders one canvas per row).
    await expect(plot.locator('canvas').first()).toBeVisible();
    await expect(status).toContainText('Added thrust to plot');

    // Space activates too (keydown blocks the page scroll, keyup adds) —
    // the second documented keyboard gesture.
    const egoItem = tree.getByRole('treeitem', { name: /^ego$/ });
    await egoItem.focus();
    await page.keyboard.press('Space');
    await expect(rowWithLegend(plot, 'ego')).toHaveCount(1);

    // Cross-run add: run B's thrust joins the stack through the inspector
    // (select the row → "Add to plot"). A channel lives in exactly one
    // row, so it starts its OWN row. The legend label is per-row now —
    // two "thrust (lbf)" rows coexist without the old chip suffix (the
    // run-name disambiguation rides the capture payloads, not the legend)
    // — so the stack's growth IS the assertion.
    await tree
      .getByRole('treeitem', { name: runB.name })
      .getByRole('button', { name: `Expand ${runB.name}` })
      .click();
    const runBThrust = page
      .locator(`#group-run-${runB.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ });
    await runBThrust.click();
    await expect(
      inspector.getByRole('button', { name: 'Add to plot' }),
    ).toBeVisible();
    await inspector.getByRole('button', { name: 'Add to plot' }).click();
    await expect(plot.locator('[data-row-id]')).toHaveCount(3);
    await expect(rowWithLegend(plot, 'thrust (lbf)')).toHaveCount(2);

    // The inspector flips to Plotted / Remove for the selected channel.
    await page
      .locator(`#group-run-${runA.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .click();
    await expect(inspector.getByText('Plotted')).toBeVisible();
    await inspector.getByRole('button', { name: 'Remove from plot' }).click();
    // Removal proves on the stack: the inspector's Remove drops the
    // single channel out of its row, so run A's thrust row is gone while
    // run B's thrust row and the ego row survive. The tree carries no
    // plotted markers any more (the + button and the sr-only "plotted"
    // went with the chips), so the inspector button flipping back to
    // "Add to plot" is the selection-side proof.
    await expect(
      inspector.getByRole('button', { name: 'Add to plot' }),
    ).toBeVisible();
    await expect(plot.locator('[data-row-id]')).toHaveCount(2);
    await expect(rowWithLegend(plot, 'thrust (lbf)')).toHaveCount(1);
    await expect(rowWithLegend(plot, 'ego')).toHaveCount(1);
    await expect(status).toContainText('Removed thrust from plot');

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('series: density floor holds a saturated zoom-in; zoom-out escape auto re-queries; row remove', async ({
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
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .focus();
    await page.keyboard.press('Enter');
    // uPlot renders one canvas per row.
    const canvas = plot.locator('canvas').first();
    await expect(canvas).toBeVisible();
    await expect
      .poll(() => seriesQueries.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    const fullRange = seriesQueries[0];
    expect(Date.parse(fullRange.from)).toBeLessThan(Date.parse(fullRange.to));

    // The first query has landed — the plot is interactive (the reload
    // button enables only on a settled status).
    const reloadButton = plot.getByRole('button', {
      name: 'Refresh',
    });
    await expect(reloadButton).toBeEnabled();

    // drag-select zoom over the canvas (the plot's native cursor drag)…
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
    // 1 Hz (600 samples over 599 s), the window's pixel density wants
    // buckets finer than the samples can fill, and the floor-aware
    // deadband holds the committed query — a re-query here would return
    // empty buckets (gaps), not detail. The window rides strictly inside
    // the full range as a pure lens.
    await page.waitForTimeout(800);
    expect(seriesQueries.length).toBe(1);

    // "Refresh" stays as the explicit override: it commits
    // the visible x-range — server-side re-downsample at the density cap
    // (REQ-ts.plot-query).
    //
    // The commit swaps the data IN PLACE: the canvas element itself
    // survives (no destroy + fresh uPlot) — a marker set before the
    // commit must still be on the canvas after it. The e2e pin for the
    // in-place swap (the map-tile landing): the plot never enters a
    // rebuild gap, so no beat is needed before the next gesture.
    await canvas.evaluate((el) => el.setAttribute('data-inplace', '1'));
    await reloadButton.click();
    await expect
      .poll(() => seriesQueries.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const zoomed = seriesQueries[seriesQueries.length - 1];
    expect(Date.parse(zoomed.from)).toBeGreaterThan(Date.parse(fullRange.from));
    expect(Date.parse(zoomed.to)).toBeLessThan(Date.parse(fullRange.to));
    await expect(reloadButton).toBeEnabled(); // the override committed
    // The chart survived — and it is the SAME chart: the marker rode the
    // commit (in-place swap), the canvas never went away.
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute('data-inplace', '1');

    // Zoom back OUT past the committed range: the lens ceiling is the
    // full-run bounds, so the window escapes — and the settle AUTO re-
    // queries at it (amendment A1's wider half: wider shows data the
    // committed window does not cover).
    const box2 = await canvas.boundingBox();
    expect(box2).not.toBeNull();
    await page.mouse.move(
      box2!.x + box2!.width * 0.5,
      box2!.y + box2!.height * 0.5,
    );
    // Zoom-out rides Ctrl+wheel (CDR item 12: the plain wheel pans).
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 200);
    await page.mouse.wheel(0, 200);
    await page.mouse.wheel(0, 200);
    await page.keyboard.up('Control');
    await expect
      .poll(() => seriesQueries.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(3);
    const widened = seriesQueries[seriesQueries.length - 1];
    expect(Date.parse(widened.from)).toBeLessThan(Date.parse(zoomed.from));
    expect(Date.parse(widened.to)).toBeGreaterThan(Date.parse(zoomed.to));
    await expect(reloadButton).toBeEnabled(); // the escape re-query committed

    // "Zoom to Fit" returns to the FULL-RUN overview (amendment A1): the
    // query re-fetches at the union of the channels' bounds — for this
    // single-channel session, the first query's range.
    const BUCKET_TOLERANCE_MS = 2500;
    await plot.getByRole('button', { name: 'Zoom to Fit' }).click();
    await expect
      .poll(() => seriesQueries.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(4);
    const overview = seriesQueries[seriesQueries.length - 1];
    expect(
      Math.abs(Date.parse(overview.from) - Date.parse(fullRange.from)),
    ).toBeLessThanOrEqual(BUCKET_TOLERANCE_MS);
    expect(
      Math.abs(Date.parse(overview.to) - Date.parse(fullRange.to)),
    ).toBeLessThanOrEqual(BUCKET_TOLERANCE_MS);
    await expect(reloadButton).toBeEnabled(); // the overview query committed

    // The row's × removes the row and flips the plot back to its empty
    // state (the chip is gone; the row's remove button is the surface).
    const row = rowWithLegend(plot, 'thrust (lbf)');
    await row
      .getByRole('button', { name: 'Remove this row from the plot' })
      .click();
    await expect(row).toHaveCount(0);
    await expect(
      plot.getByText('Drag a channel here, or focus one in the tree'),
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

  test('dragging a channel row onto the plot adds it (pointer path)', async ({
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

    // The whole channel row is the drag surface (Mark's nit: no grip
    // button — press anywhere on the row and it grabs; the row's
    // interactive children opt out). Press at a quarter of the row's
    // width — the label, safely clear of the caret column.
    const row = tree.getByRole('treeitem', { name: /thrust \(lbf\)/ });
    const rowBox = await row.boundingBox();
    const plotBox = await plot.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(plotBox).not.toBeNull();

    await page.mouse.move(
      rowBox!.x + rowBox!.width * 0.25,
      rowBox!.y + rowBox!.height / 2,
    );
    await page.mouse.down();
    // ≥4px: the drag becomes active and the plot panel highlights as the
    // drop target.
    await page.mouse.move(rowBox!.x + 20, rowBox!.y + rowBox!.height / 2, {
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

    await expect(rowWithLegend(plot, 'thrust (lbf)')).toHaveCount(1);
    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // UR-1-1 (review round 1 regression): a row that has been through a
  // fold/restore cycle and a per-channel hide/show, then focused, must draw
  // its trace — grid and y-axis alone is the dead lane this pins. The
  // reviewer's scenario named a MERGED row; the fixture's two runs carry
  // identical channel labels, so a merge target can't be addressed
  // unambiguously through the tree, and the fold/restore + hide/show + focus
  // surface is the same one. Pinned here on a single-channel row.
  test('plot: focus after fold/restore + hide/show still draws the trace', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page, [runA.name]);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    const plot = page.getByRole('region', { name: 'Plot' });
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();

    // Two single-channel rows: thrust (the focus target) and ego (the
    // fold/restore cycle). Each add settles before the next — the tree
    // re-renders as a row lands, so a second Enter fired into that window
    // would miss.
    const thrustRow = rowWithLegend(plot, 'thrust (lbf)');
    await tree.getByRole('treeitem', { name: /thrust \(lbf\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(thrustRow).toBeVisible();
    const egoRow = rowWithLegend(plot, 'ego');
    await tree.getByRole('treeitem', { name: /^ego$/ }).focus();
    await page.keyboard.press('Enter');
    await expect(egoRow).toBeVisible();

    // Per-channel hide/show on the focus target — the recorded trigger.
    // Hiding collapses the trace to its all-null column; showing commits the
    // data back under the SAME channel layout, the in-place swap path.
    await thrustRow
      .getByRole('button', { name: /Hide .* from the plot$/ })
      .click();
    const showButton = thrustRow.getByRole('button', {
      name: /Show .* in the plot$/,
    });
    await expect(showButton).toBeVisible();
    await showButton.click();
    await expect(
      thrustRow.getByRole('button', { name: /Hide .* from the plot$/ }),
    ).toBeVisible();

    // Fold/restore cycle on the OTHER row.
    await egoRow
      .getByRole('button', { name: 'Collapse this row to a header strip' })
      .click();
    const restoreButton = egoRow.getByRole('button', {
      name: /Expand .* from the strip$/,
    });
    await expect(restoreButton).toBeVisible();
    await restoreButton.click();
    await expect(egoRow).toBeVisible();

    // Focus the thrust row: the layout change remounts its panel and the
    // trace must come back with it.
    await thrustRow
      .getByRole('button', { name: 'Expand this row to full height' })
      .click();

    // The focused row draws its trace — lit pixels well clear of the dead-
    // lane floor (a blank lane reads near zero; gridlines stay under the
    // luminance threshold). Polled: the remount re-queries before it lands.
    await expect
      .poll(() => rowTraceLitPixels(page, 'thrust (lbf)'), {
        timeout: 10_000,
      })
      .toBeGreaterThan(400);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // R-4 (review round 1 regression): a failed series query must not leave
  // the plot in a dead-end state — a failed add stays retryable (no row,
  // but the add path still works). The remove half of R-4 is gone by
  // construction since the demo pass: removal is pure client-side (the row
  // stack AND the series filter in one commit, no re-query), so it cannot
  // fail —
  /**
   * The confirm-removal flow end to end (round-5 G-1's browser coverage):
   * the × on a run WITH plotted channels opens a dialog listing exactly
   * what the plot loses; cancel keeps everything; confirm drops run + row
   * in one client-side commit. Includes an axe scan of the open dialog —
   * the scan waits out the 100ms entry animation first, because
   * mid-animation opacity blending reads as contrast violations (the
   * round-5 reviewer's probes caught exactly that flake; the dialog's
   * centering translate means the computed transform is never 'none', so
   * a fixed settle delay is the honest signal).
   */
  test('removing a run with plotted channels: confirm lists the loss; cancel keeps; confirm drops both', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page, [runA.name]);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    const plot = page.getByRole('region', { name: 'Plot' });

    // Plot run A's thrust, so the removal has something to lose.
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();
    const thrustRow = rowWithLegend(plot, 'thrust (lbf)');
    await tree.getByRole('treeitem', { name: /thrust \(lbf\)/ }).focus();
    await page.keyboard.press('Enter');
    await expect(thrustRow).toBeVisible();

    // × on the run row → the confirm dialog.
    const removeRunButton = tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Remove ${runA.name} from explore` });
    await removeRunButton.click();
    const dialog = page.getByRole('dialog', {
      name: new RegExp(`remove ${runA.name} from explore`, 'i'),
    });
    await expect(dialog).toBeVisible();
    // The disclosure IS the list — name + unit, exactly one channel.
    await expect(dialog).toContainText('1 plotted channel');
    await expect(dialog.getByRole('listitem')).toHaveText(['thrust (lbf)']);

    // Settle the entry animation before the axe scan (see doc comment).
    await page.waitForTimeout(250);
    await expectNoViolations(page, 'explore removal confirm open');

    // Cancel keeps run + row.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(
      tree.getByRole('treeitem', { name: runA.name }),
    ).toBeVisible();
    await expect(thrustRow).toBeVisible();

    // × again → confirm → run row + plot row drop together (one
    // client-side commit, no re-query; the outage variant is pinned by
    // the next test).
    await removeRunButton.click();
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole('button', { name: 'Remove run and channels' })
      .click();
    await expect(dialog).toBeHidden();
    await expect(
      tree.getByRole('treeitem', { name: runA.name }),
    ).toHaveCount(0);
    await expect(plot.locator('[data-row-id]')).toHaveCount(0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // (b) pins that it stays instant under a query outage, (c) pins the
  // stale-error cleanup. Injected failures produce console resource errors
  // by design, so this test does not run the console-error watcher
  // (every other test does).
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
    // The counter pins (b): a removal must never reach the query path.
    // The failure is a GraphQL error (the realistic shape — the
    // deleted-source seed fails the same way), so the announced message
    // is deterministic and (a) can pin it.
    let failedSeriesRequests = 0;
    const failSeries = async () => {
      failedSeriesRequests = 0;
      await page.route('**/query', async (route) => {
        const body = route.request().postData() ?? '';
        if (body.includes('series(input')) {
          failedSeriesRequests += 1;
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({
              errors: [{ message: 'injected series failure' }],
            }),
          });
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
      rowWithLegend(plot, 'thrust (lbf)')
        .getByRole('button', { name: 'Remove this row from the plot' })
        .click();

    // (a) A failed add leaves the stack EMPTY — a failed add commits no
    // row (R-4: nothing commits, adding again re-attempts) — and the
    // failure is announced AND shown on the plot-notice surface: a failed
    // add commits nothing, so no row-level strip can render, and the
    // session-level notice is the visible reason (TW-G1 / E2E-OBS-2 — the
    // announcement alone leaves a sighted user staring at an empty plot).
    // The add path stays operable: with the failure lifted, the same add
    // works.
    const status = page.getByRole('status');
    await failSeries();
    await addChannel(/thrust \(lbf\)/);
    await expect(status).toContainText('injected series failure');
    // The VISIBLE surface carries the same reason (the announcement alone
    // is no longer the only feedback).
    await expect(plot.getByRole('alert')).toContainText(
      'injected series failure',
    );
    await expect(plot.locator('[data-row-id]')).toHaveCount(0);
    await expect(
      plot.getByText('Drag a channel here, or focus one in the tree'),
    ).toBeVisible();

    await page.unroute('**/query');
    await addChannel(/thrust \(lbf\)/);
    await expect(rowWithLegend(plot, 'thrust (lbf)')).toHaveCount(1);

    // Plot a second channel so the removal in (b) has survivors — the old
    // re-query path re-queried them; the client-side path must not.
    await addChannel(/^ego$/);
    await expect(rowWithLegend(plot, 'ego')).toHaveCount(1);

    // (b) Removal cannot fail: it is pure client-side (demo pass — Mark's
    // latency ask: the row AND the series filter in the same commit, no
    // re-query, R-4's optimistic-remove/rollback dance is moot), so even
    // with every series query dying the row leaves in the same commit —
    // and the removal made no series request at all.
    await failSeries();
    await removeThrust();
    await expect(rowWithLegend(plot, 'thrust (lbf)')).toHaveCount(0);
    await expect(status).toContainText('Removed thrust from plot');
    expect(
      failedSeriesRequests,
      'removal must not re-query the survivors',
    ).toBe(0);

    // (c) The outage still blocks adds, and the plot is never a dead end
    // in either direction: the failed add leaves the stack empty, and
    // removing the last row mid-outage still resets to the empty state
    // (no query needed).
    await addChannel(/thrust \(lbf\)/);
    await expect(plot.locator('[data-row-id]')).toHaveCount(1);
    await rowWithLegend(plot, 'ego')
      .getByRole('button', { name: 'Remove this row from the plot' })
      .click();
    await expect(plot.locator('[data-row-id]')).toHaveCount(0);
    await expect(
      plot.getByText('Drag a channel here, or focus one in the tree'),
    ).toBeVisible();
    await page.unroute('**/query');
  });

  // plot-resolution: the wire carries the bucket count the plot actually
  // used. Live queries derive it from the measured plot width (D1 — one
  // bucket per pixel column, after the pre-measurement fallback); a
  // snapshot freezes that count and the seed path replays it verbatim
  // (D6), never re-deriving from the recipient's width.
  test('series requests carry the pixel-derived bucket count; snapshot replay freezes it', async ({
    page,
    context,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoExplore(page, [runA.name]);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    await tree
      .getByRole('treeitem', { name: runA.name })
      .getByRole('button', { name: `Expand ${runA.name}` })
      .click();

    // Capture every series query's input plus the capture mutation's input;
    // the createPlotSnapshot mutation is forwarded untouched so the app
    // sees the real response (the code below is read from it).
    const seriesInputs: { buckets?: number }[] = [];
    let storedBuckets: number | undefined;
    let snapshotCode = '';
    await page.route('**/query', async (route) => {
      const body = route.request().postData() ?? '';
      if (body.includes('series(input')) {
        try {
          const input = JSON.parse(body).variables?.input;
          if (input) seriesInputs.push(input);
        } catch {
          // unexpected body shape — the assertions below fail loudly
        }
        await route.fallback();
        return;
      }
      if (body.includes('createPlotSnapshot(input')) {
        const resp = await route.fetch();
        const json = await resp.json();
        snapshotCode = json?.data?.createPlotSnapshot?.code ?? '';
        storedBuckets = JSON.parse(body).variables?.input?.buckets;
        await route.fulfill({ response: resp });
        return;
      }
      await route.fallback();
    });

    const addChannel = async (nameRegex: RegExp) => {
      await tree.getByRole('treeitem', { name: nameRegex }).focus();
      await page.keyboard.press('Enter');
    };
    const plotRegion = page.getByRole('region', { name: 'Plot' });

    // The fixture: 600 samples over 599 s — a 1 Hz channel. The density
    // floor caps every query at the 599 one-second buckets the samples can
    // fill; the wire count is min(requested, cap).
    const DENSITY_CAP = 599;

    // First add: the plot is not mounted yet — the pre-measurement
    // fallback (the schema default) is the only count available, trimmed
    // to the cap.
    await addChannel(/thrust/);
    await expect(rowWithLegend(plotRegion, 'thrust (lbf)')).toHaveCount(1);
    expect(seriesInputs[0]?.buckets).toBe(DENSITY_CAP);

    // The plot is mounted and measured; the second add derives the count
    // from its width (D1), capped the same way. The formula pins both
    // halves: the pixel derivation while the width is under the cap, the
    // cap itself above it. The measured element is the row's chart
    // container — what getPlotWidth reads (the row's legend column takes
    // w-48 of the pane, so the old canvas-parent idiom no longer spans
    // the plot area).
    const plotWidth = await firstRowPlotWidth(page);
    expect(plotWidth).toBeGreaterThan(0);
    await addChannel(/^ego$/);
    await expect(rowWithLegend(plotRegion, 'ego')).toHaveCount(1);
    expect(seriesInputs[1]?.buckets).toBe(Math.min(plotWidth, DENSITY_CAP));

    // Capture freezes the count in use (the queriedBuckets the last
    // successful load committed).
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], {
        origin: process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080',
      });
    await plotRegion.getByRole('button', { name: 'Snapshot', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Snapshot created');
    expect(snapshotCode).toMatch(/[a-z0-9]{10}/);
    expect(storedBuckets).toBe(Math.min(plotWidth, DENSITY_CAP));

    // The seed replays the stored count verbatim — even on a differently
    // sized recipient page, where width derivation (capped) would pick a
    // different number (D6).
    const recipient = await context.newPage();
    await recipient.setViewportSize({ width: 1000, height: 800 });
    const seedInputs: { buckets?: number }[] = [];
    await recipient.route('**/query', async (route) => {
      const body = route.request().postData() ?? '';
      if (body.includes('series(input')) {
        try {
          const input = JSON.parse(body).variables?.input;
          if (input) seedInputs.push(input);
        } catch {
          // see above
        }
      }
      await route.fallback();
    });
    await recipient.goto(`/explore/snapshot/${snapshotCode}`);
    // The seed lands as ONE row over both captured channels.
    await expect(
      rowWithLegend(recipient, 'thrust (lbf)'),
    ).toHaveCount(1);
    expect(seedInputs[0]?.buckets).toBe(Math.min(plotWidth, DENSITY_CAP));

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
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
      .locator(`#group-run-${runA.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ });
    await runAThrust.click();
    await expectNoViolations(page, 'explore channel selected');

    await runAThrust.focus();
    await page.keyboard.press('Enter');
    await expect(
      rowWithLegend(page.getByRole('region', { name: 'Plot' }), 'thrust (lbf)'),
    ).toHaveCount(1);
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
