import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  AUTH_STATE,
  createRun,
  deleteRunById,
  expectNoViolations,
  gql,
  rowWithLegend,
  scopeRuns,
  uniqueName,
  uploadAndWaitComplete,
  watchConsoleErrors,
} from './helpers';

// Covers the row-plot slice's row-stack journeys (docs/test-plan.md,
// REQ-ts.row-*): the NEW DOM's behaviors, as opposed to the translation
// round's coverage of the old surfaces on the new DOM.
//   row-create  — a tree drag onto EMPTY plot space starts a row (the Enter
//                 keyboard path is pinned by timeseries.spec.ts).
//   row-merge   — a tree drag onto an existing row merges into it (row count
//                 unchanged, the legend gains the channel, the mid-gesture
//                 drop highlight); a plotted channel MOVES on redrop (D1's
//                 exactly-one-row).
//   row-cursor  — the dual cursor (D4 + the CDR amendment): hovering a row
//                 makes IT the source — its primary crosshair tracks the raw
//                 pointer — while every other row draws a second, distinct-
//                 colored cursor floored DOWN in time to its own latest data
//                 point; each legend reads at its own cursor time; leaving
//                 clears both. One shared lens (D3): a triggered zoom
//                 re-queries every row at the shared range and the stack's
//                 time axis follows.
//   row-expand  — focus mode (D6): the expanded row fills the plot area, the
//                 others collapse to header strips; restore returns the
//                 stack; axe in focus mode.
//   row-arrange — amendment A1: dragging a row's legend above another
//                 reorders the stack (insertion line by drop half).
//   row-query   — D7 request capture: K rows issue K `series` queries at the
//                 shared range, each carrying that row's channels — never one
//                 query with the flat set — and the fan-out rides the
//                 existing operation (no new GraphQL surface).
//
// Two assertions live below the DOM line and are NOT claimed here: the
// crosshair's native lines are uPlot-canvas-drawn (the snapped HAIRLINE is a
// DOM sibling the stack places — that part IS asserted), and the per-row
// visual lens follow (setXWindow -> setScale) is a canvas scale write whose
// DOM-observable proxies are the stack's time-axis strip and the fan-out
// queries (both asserted); the broadcast mechanics are pinned at the unit
// level (Explore.test.tsx, TimeseriesPlot.test.tsx). The 20-channel cap
// rejection is unit-only (rowModel.test.ts): the committed fixtures carry 2
// channels (telemetry) and 4 (the multistream pair) — no 21+ fixture exists,
// and fabricating one is out of scope.
//
// Driven by the committed telemetry fixture (timestamp + thrust [lbf] + ego,
// 600 rows at 1s intervals — see timeseries.spec.ts). Prerequisite: a running
// reData instance with timeseries configured.

test.describe.configure({ timeout: 180_000 });

interface SeriesInput {
  channelIds: string[];
  from: string;
  to: string;
  buckets?: number;
}

test.describe('row stack (row-plot)', () => {
  // Two runs with the same fixture ingested: run A drives the journeys, run
  // B supplies a second same-label channel for the move-on-redrop leg.
  let runA: { id: string; name: string };
  let runB: { id: string; name: string };
  const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
    try {
      const nameA = uniqueName('e2e row A');
      const nameB = uniqueName('e2e row B');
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

  /** /explore with both fixture runs in scope. */
  async function gotoExplore(page: Page) {
    await page.goto('/explore');
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    await scopeRuns(page, [runA.name, runB.name]);
  }

  async function expandRun(page: Page, target: { id: string; name: string }) {
    await page
      .getByRole('tree', { name: 'Runs and telemetry channels' })
      .getByRole('treeitem', { name: target.name })
      .getByRole('button', { name: `Expand ${target.name}` })
      .click();
  }

  /** The keyboard add path — setup for the journeys under test. */
  async function addChannelByKey(page: Page, runId: string, nameRegex: RegExp) {
    await page
      .locator(`#group-run-${runId}`)
      .getByRole('treeitem', { name: nameRegex })
      .focus();
    await page.keyboard.press('Enter');
  }

  /** The legend's value column: one span per channel, '—' until a cursor. */
  function legendValues(row: Locator): Locator {
    return row.locator('li > span:last-child');
  }

  /**
   * The two cursor hairlines (the dual-cursor amendment). Each is a DOM
   * sibling uPlot's canvas leaves for the stack to place, tagged by role:
   * the PRIMARY (data-cursor="primary", foreground/40) is the source row's
   * raw-pointer crosshair; the SECONDARY (data-cursor="secondary", chart-3)
   * is a non-source row's floor-snapped second cursor. A row shows exactly
   * one. Hidden until its cursor exists.
   */
  function primaryHairline(row: Locator): Locator {
    return row.locator('div[data-cursor="primary"]');
  }
  function secondaryHairline(row: Locator): Locator {
    return row.locator('div[data-cursor="secondary"]');
  }

  /** The stack's shared time-axis labels (D5 — rendered once, at the bottom). */
  async function axisLabels(page: Page): Promise<string> {
    return (
      await page
        .locator('[data-testid="stack-time-axis"] span')
        .allTextContents()
    ).join('|');
  }

  /** Waits for the axis to speak a different lens, then returns its labels. */
  async function waitForAxisChange(page: Page, previous: string) {
    await expect
      .poll(async () => (await axisLabels(page)) !== previous, {
        timeout: 15_000,
      })
      .toBe(true);
    return axisLabels(page);
  }

  /** Captures every series query's input as it goes out. */
  function captureSeries(page: Page): SeriesInput[] {
    const seriesInputs: SeriesInput[] = [];
    page.on('request', (req) => {
      const body = req.postData();
      if (!body?.includes('series(input')) return;
      try {
        const input = JSON.parse(body).variables?.input;
        if (input) seriesInputs.push(input);
      } catch {
        // unexpected body shape — the assertions below fail loudly
      }
    });
    return seriesInputs;
  }

  // --- row-create + row-merge + D1's exactly-one-row (the drag path) -------

  test('drag: empty space starts a row, a row merges, a plotted channel moves on redrop', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    const plot = page.getByRole('region', { name: 'Plot' });
    const status = page.getByRole('status');
    await expandRun(page, runA);

    // The channel ids for the merge's query-shape assertion.
    const { runChannels } = await gql<{
      runChannels: { id: string; name: string }[];
    }>(
      page.request,
      'query($runId: ID!) { runChannels(runId: $runId) { id name } }',
      { runId: runA.id },
    );
    const thrustId = runChannels.find((c) => c.name === 'thrust')!.id;
    const egoId = runChannels.find((c) => c.name === 'ego')!.id;
    const seriesInputs = captureSeries(page);

    // --- row-create: a drag onto EMPTY plot space starts a row -------------
    await expect(
      plot.getByText('Drag a channel here, or focus one in the tree'),
    ).toBeVisible();
    const thrustItem = page
      .locator(`#group-run-${runA.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ });
    const thrustBox = await thrustItem.boundingBox();
    const plotBox = await plot.boundingBox();
    expect(thrustBox).not.toBeNull();
    expect(plotBox).not.toBeNull();

    await page.mouse.move(
      thrustBox!.x + thrustBox!.width * 0.25,
      thrustBox!.y + thrustBox!.height / 2,
    );
    await page.mouse.down();
    // ≥4px: the drag arms and the plot panel lights up as the drop target.
    await page.mouse.move(
      thrustBox!.x + 20,
      thrustBox!.y + thrustBox!.height / 2,
      {
        steps: 3,
      },
    );
    await expect(plot).toHaveAttribute('data-dropping', /target|over/);
    await page.mouse.move(
      plotBox!.x + plotBox!.width / 2,
      plotBox!.y + plotBox!.height / 2,
      { steps: 8 },
    );
    await expect(plot).toHaveAttribute('data-dropping', 'over');
    // Mid-gesture over EMPTY plot space: the placeholder footprints the
    // landing (the drop appends a row here), and the empty-state hint gives
    // way to it.
    await expect(plot.getByTestId('row-drop-placeholder')).toBeVisible();
    await expect(
      plot.getByText('Drag a channel here, or focus one in the tree'),
    ).toHaveCount(0);
    await page.mouse.up();

    // The drop started a row: its chart mounts and the add announces.
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await expect(rowThrust.locator('canvas').first()).toBeVisible();
    await expect(status).toContainText('Added thrust to plot');
    await expect(
      plot.getByText('Drag a channel here, or focus one in the tree'),
    ).toHaveCount(0);

    // --- row-merge: a drag onto the row merges into it ---------------------
    const egoItem = page
      .locator(`#group-run-${runA.id}`)
      .getByRole('treeitem', { name: /^ego$/ });
    const egoBox = await egoItem.boundingBox();
    const rowBox = await rowThrust.boundingBox();
    expect(egoBox).not.toBeNull();
    expect(rowBox).not.toBeNull();
    const mark = seriesInputs.length;

    await page.mouse.move(
      egoBox!.x + egoBox!.width * 0.25,
      egoBox!.y + egoBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(egoBox!.x + 20, egoBox!.y + egoBox!.height / 2, {
      steps: 3,
    });
    await page.mouse.move(
      rowBox!.x + rowBox!.width / 2,
      rowBox!.y + rowBox!.height / 2,
      { steps: 8 },
    );
    // Mid-gesture: the row under the pointer is the drop target — the
    // highlight RowPanel paints while a tree drag hovers it. Over a ROW the
    // ring carries the target: the empty-space placeholder is gone.
    await expect(rowThrust).toHaveClass(/ring-link/);
    await expect(plot).toHaveAttribute('data-dropping', 'over');
    await expect(plot.getByTestId('row-drop-placeholder')).toHaveCount(0);
    await page.mouse.up();

    // The merge: the row count is unchanged, the legend gains the channel,
    // and the row re-queries as ONE unit carrying both channels (D7: the row
    // is the query unit, not the channel).
    await expect(status).toContainText('Added ego to plot');
    await expect(plot.locator('[data-row-id]')).toHaveCount(1);
    await expect(rowThrust.locator('li')).toHaveCount(2);
    await expect(rowThrust).toContainText('ego');
    const mergeQueries = seriesInputs.slice(mark);
    expect(mergeQueries).toHaveLength(1);
    expect([...mergeQueries[0].channelIds].sort()).toEqual(
      [thrustId, egoId].sort(),
    );

    // --- D1: a plotted channel MOVES on redrop ------------------------------
    await expandRun(page, runB);
    await addChannelByKey(page, runB.id, /thrust \(lbf\)/);
    await expect(status).toContainText('Added thrust to plot');
    await expect(plot.locator('[data-row-id]')).toHaveCount(2);

    // Drag run A's thrust (already plotted, in the merged row) onto run B's
    // thrust row: it leaves the merged row (which keeps ego) and joins the
    // target — a channel lives in exactly one row, so no duplicate and no
    // dead row behind it.
    const movedBox = await thrustItem.boundingBox();
    const targetRow = plot.locator('[data-row-id]').nth(1);
    const targetBox = await targetRow.boundingBox();
    expect(movedBox).not.toBeNull();
    expect(targetBox).not.toBeNull();
    await page.mouse.move(
      movedBox!.x + movedBox!.width * 0.25,
      movedBox!.y + movedBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      movedBox!.x + 20,
      movedBox!.y + movedBox!.height / 2,
      {
        steps: 3,
      },
    );
    await page.mouse.move(
      targetBox!.x + targetBox!.width / 2,
      targetBox!.y + targetBox!.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();

    await expect(plot.locator('[data-row-id]')).toHaveCount(2);
    const egoRow = rowWithLegend(plot, 'ego');
    await expect(egoRow).toHaveCount(1);
    await expect(egoRow.locator('li')).toHaveCount(1);
    await expect(egoRow).not.toContainText('thrust');
    const thrustRow = rowWithLegend(plot, 'thrust (lbf)');
    await expect(thrustRow).toHaveCount(1);
    await expect(thrustRow.locator('li')).toHaveCount(2);
    // The same-label pair disambiguates by run name (seriesLabels).
    await expect(thrustRow).toContainText(runA.name);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('the placeholder footprints the END-of-stack landing; the drop appends the row there', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    await expandRun(page, runB);
    const plot = page.getByRole('region', { name: 'Plot' });
    const status = page.getByRole('status');

    // Run B's thrust channel id: the appended row's legend label collides
    // with run A's (same fixture, same label), so the query shape is the
    // identity proof.
    const { runChannels: runBChannels } = await gql<{
      runChannels: { id: string; name: string }[];
    }>(
      page.request,
      'query($runId: ID!) { runChannels(runId: $runId) { id name } }',
      { runId: runB.id },
    );
    const runBThrustId = runBChannels.find((c) => c.name === 'thrust')!.id;
    const seriesInputs = captureSeries(page);

    // Two rows to start — one add at a time: a second add while the first
    // row's query is still in flight is rejected by the busy window.
    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    await expect(plot.locator('[data-row-id]')).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    await expect(plot.locator('[data-row-id]')).toHaveCount(2);
    const mark = seriesInputs.length;

    // The rows fill the plot area, so the only non-row surface inside the
    // plot pane is the toolbar's empty right end — drag run B's thrust there.
    const movedItem = page
      .locator(`#group-run-${runB.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ });
    const movedBox = await movedItem.boundingBox();
    const plotBox = await plot.boundingBox();
    expect(movedBox).not.toBeNull();
    expect(plotBox).not.toBeNull();
    await page.mouse.move(
      movedBox!.x + movedBox!.width * 0.25,
      movedBox!.y + movedBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(movedBox!.x + 20, movedBox!.y + movedBox!.height / 2, {
      steps: 3,
    });
    await page.mouse.move(plotBox!.x + plotBox!.width - 16, plotBox!.y + 12, {
      steps: 8,
    });

    // Mid-gesture over empty space: the placeholder footprints the landing —
    // the LAST item of the scrolling column, below every existing row.
    const placeholder = plot.getByTestId('row-drop-placeholder');
    await expect(placeholder).toBeVisible();
    const lastRowBox = await plot
      .locator('[data-row-id]')
      .last()
      .boundingBox();
    const placeholderBox = await placeholder.boundingBox();
    expect(lastRowBox).not.toBeNull();
    expect(placeholderBox).not.toBeNull();
    expect(placeholderBox!.y).toBeGreaterThanOrEqual(
      lastRowBox!.y + lastRowBox!.height - 1,
    );

    // Drop: the row lands where the placeholder promised — appended at the
    // END of the stack, and its query carries run B's thrust channel.
    await page.mouse.up();
    await expect(status).toContainText('Added thrust to plot');
    await expect(plot.locator('[data-row-id]')).toHaveCount(3);
    await expect
      .poll(
        () =>
          seriesInputs
            .slice(mark)
            .some(
              (q) =>
                q.channelIds.length === 1 && q.channelIds[0] === runBThrustId,
            ),
        { timeout: 10_000 },
      )
      .toBe(true);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // row-cursor: the dual cursor (D4 + the CDR amendment)

  test('dual cursor: the hovered row tracks the pointer, the others floor a distinct-colored second cursor; leaving clears both', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });

    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    const rowEgo = rowWithLegend(plot, 'ego');
    await expect(rowEgo).toHaveCount(1);
    // Both rows' charts have landed — the legends can read.
    await expect(rowThrust.locator('canvas').first()).toBeVisible();
    await expect(rowEgo.locator('canvas').first()).toBeVisible();

    const value1 = legendValues(rowThrust).first();
    const value2 = legendValues(rowEgo).first();
    // Before a cursor exists: em dashes, and NEITHER hairline on either row.
    await expect(value1).toHaveText('—');
    await expect(value2).toHaveText('—');
    await expect(primaryHairline(rowThrust)).toBeHidden();
    await expect(secondaryHairline(rowThrust)).toBeHidden();
    await expect(primaryHairline(rowEgo)).toBeHidden();
    await expect(secondaryHairline(rowEgo)).toBeHidden();

    // Hover row 1's plot. Row 1 is the cursor's SOURCE: its PRIMARY hairline
    // tracks the raw pointer (visible), its SECONDARY stays hidden. Row 2 is
    // NOT the source: its SECONDARY hairline (a distinct color) is the only
    // cursor it draws, floored to its own latest data point.
    const box = await rowThrust.locator('canvas').first().boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    // Every row's legend reads (values at that row's cursor time), and each
    // stamps its own cursor time.
    await expect(value1).toContainText(/\d/);
    await expect(value2).toContainText(/\d/);
    await expect(rowThrust.locator('div.mt-1')).toBeVisible();
    await expect(rowEgo.locator('div.mt-1')).toBeVisible();
    // The source shows ONLY its primary; the other row ONLY its secondary.
    await expect(primaryHairline(rowThrust)).toBeVisible();
    await expect(secondaryHairline(rowThrust)).toBeHidden();
    await expect(secondaryHairline(rowEgo)).toBeVisible();
    await expect(primaryHairline(rowEgo)).toBeHidden();
    // The second cursor's color is DISTINCT from the primary hairline's.
    await expect(secondaryHairline(rowEgo)).toHaveClass(/bg-chart-3/);
    await expect(primaryHairline(rowThrust)).toHaveClass(/bg-foreground\/40/);
    // Row 2's cursor floors DOWN in time: at or before row 1's raw pointer
    // position (the rows share one lens + width, so px is monotonic in time).
    const primaryLeft = await primaryHairline(rowThrust).evaluate((el) =>
      parseFloat(el.style.left),
    );
    const secondaryLeft = await secondaryHairline(rowEgo).evaluate((el) =>
      parseFloat(el.style.left),
    );
    expect(secondaryLeft).toBeLessThanOrEqual(primaryLeft);

    // Move off the plots: BOTH cursors clear on every row and the em dashes
    // return.
    const toolbarBox = await plot
      .getByRole('button', { name: 'Zoom to Fit' })
      .boundingBox();
    expect(toolbarBox).not.toBeNull();
    await page.mouse.move(
      toolbarBox!.x + toolbarBox!.width / 2,
      toolbarBox!.y + toolbarBox!.height / 2,
    );
    await expect(value1).toHaveText('—');
    await expect(value2).toHaveText('—');
    await expect(primaryHairline(rowThrust)).toBeHidden();
    await expect(secondaryHairline(rowThrust)).toBeHidden();
    await expect(primaryHairline(rowEgo)).toBeHidden();
    await expect(secondaryHairline(rowEgo)).toBeHidden();

    // The cursor's source FOLLOWS the pointer: hovering the OTHER row makes
    // IT the source (its primary tracks the pointer) and row 1 drops to a
    // floor-snapped secondary.
    const box2 = await rowEgo.locator('canvas').first().boundingBox();
    expect(box2).not.toBeNull();
    await page.mouse.move(
      box2!.x + box2!.width / 2,
      box2!.y + box2!.height / 2,
    );
    await expect(value1).toContainText(/\d/);
    await expect(value2).toContainText(/\d/);
    await expect(primaryHairline(rowEgo)).toBeVisible();
    await expect(secondaryHairline(rowEgo)).toBeHidden();
    await expect(secondaryHairline(rowThrust)).toBeVisible();
    await expect(primaryHairline(rowThrust)).toBeHidden();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- row-cursor's lens half + row-query's fan-out (D3/D7) ------------------

  test('shared lens: a triggered zoom re-queries every row at the shared range; the axis follows', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });
    const status = page.getByRole('status');
    const seriesInputs = captureSeries(page);

    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    const rowEgo = rowWithLegend(plot, 'ego');
    await expect(rowEgo).toHaveCount(1);
    const canvas1 = rowThrust.locator('canvas').first();
    const canvas2 = rowEgo.locator('canvas').first();
    await expect(canvas1).toBeVisible();
    await expect(canvas2).toBeVisible();

    // The axis speaks the shared lens (D5) — it has labels once a range
    // committed. (The first add queried row 1 alone; the second re-queried
    // BOTH rows at the shared range — the row-query spec pins that shape.)
    await expect
      .poll(async () => (await axisLabels(page)) !== '', { timeout: 10_000 })
      .toBe(true);
    const t0 = await axisLabels(page);
    const full = seriesInputs[0];

    // Zoom row 1 IN (drag-select) — the window rides strictly inside the
    // queried range. Whether the settle re-queries depends on the committed
    // bucket count's density (the per-row deadband); either way the window
    // is what the next step commits.
    const box = await canvas1.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(
      box!.x + box!.width * 0.3,
      box!.y + box!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.6,
      box!.y + box!.height * 0.5,
      { steps: 10 },
    );
    await page.mouse.up();

    // "Refresh" commits the visible window explicitly: the
    // fan-out re-queries EVERY row at it — one query per row, same range,
    // each carrying only its row's channel (D7: the row is the query unit).
    const reloadButton = plot.getByRole('button', {
      name: 'Refresh',
    });
    // The drag's settle lands a frame after the release (item 20) and may
    // start its own re-query — the per-row deadband's call. Wait for the
    // stack to QUIESCE before marking: the query count stable across a
    // settle window and the button enabled (the landing marker — the
    // deep-zoom journey's idiom). The mark then sits after every
    // settle-driven query, whatever the deadband decided, and the reload
    // click rides a clear busy guard.
    await expect
      .poll(
        async () => {
          const count = seriesInputs.length;
          await page.waitForTimeout(600);
          return (
            seriesInputs.length === count &&
            (await reloadButton.isEnabled())
          );
        },
        {
          timeout: 15_000,
          message: 'the stack quiesces after the drag settle',
        },
      )
      .toBe(true);
    const mark = seriesInputs.length;
    await reloadButton.click();
    await expect(status).toContainText('Plot re-queried at the current range');
    const reloadQueries = seriesInputs.slice(mark);
    expect(reloadQueries).toHaveLength(2);
    expect(reloadQueries[0].from).toBe(reloadQueries[1].from);
    expect(reloadQueries[0].to).toBe(reloadQueries[1].to);
    const zoomed = reloadQueries[0];
    expect(Date.parse(zoomed.from)).toBeGreaterThan(Date.parse(full.from));
    expect(Date.parse(zoomed.to)).toBeLessThan(Date.parse(full.to));
    // Each query carries ONE row's channel — the two rows' channels as
    // separate queries, not the flat set in one.
    expect(reloadQueries[0].channelIds).toHaveLength(1);
    expect(reloadQueries[1].channelIds).toHaveLength(1);
    expect(reloadQueries[0].channelIds[0]).not.toBe(
      reloadQueries[1].channelIds[0],
    );
    // The axis follows the committed lens.
    const t1 = await waitForAxisChange(page, t0);

    // Zoom row 1 back OUT past the committed window: the settle escapes the
    // range — the lens broadcasts and the re-query fans out at the widened
    // range, ONE query per row. Row 2's plot survives in place (the
    // broadcast is a scale write, not a rebuild).
    await canvas2.evaluate((el) => el.setAttribute('data-lens-follow', '1'));
    const box2 = await canvas1.boundingBox();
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
      .poll(() => seriesInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(mark + 4);
    await page.waitForTimeout(800);
    expect(seriesInputs.length, 'one query per row per settle, no more').toBe(
      mark + 4,
    );
    const widened = seriesInputs.slice(mark + 2);
    expect(widened).toHaveLength(2);
    expect(widened[0].from).toBe(widened[1].from);
    expect(widened[0].to).toBe(widened[1].to);
    expect(Date.parse(widened[0].from)).toBeLessThan(Date.parse(zoomed.from));
    expect(Date.parse(widened[0].to)).toBeGreaterThan(Date.parse(zoomed.to));
    // Row 2's chart was never rebuilt — the marker rode the broadcast.
    await expect(canvas2).toHaveAttribute('data-lens-follow', '1');
    // The axis follows the widened lens.
    const t2 = await waitForAxisChange(page, t1);
    expect(t2).not.toBe(t1);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // CDR item 12: middle-drag pans a row along time. The pan rides the
  // existing lens machinery (live interim broadcast + the settle's escape
  // re-query); this journey pins the gesture end-to-end against the REAL
  // uPlot — jsdom's stub cannot show that button 1 coexists with uPlot's
  // own drag-zoom (filtBtn0) and cursor tracking.

  test('middle-drag pans a row; the stack follows and a pan past the committed range re-queries', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });
    const seriesInputs = captureSeries(page);

    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    const rowEgo = rowWithLegend(plot, 'ego');
    await expect(rowEgo).toHaveCount(1);
    const canvas1 = rowThrust.locator('canvas').first();
    const canvas2 = rowEgo.locator('canvas').first();
    await expect(canvas1).toBeVisible();
    await expect(canvas2).toBeVisible();
    await expect
      .poll(async () => (await axisLabels(page)) !== '', { timeout: 10_000 })
      .toBe(true);

    // Zoom row 1 IN (drag-select): the settle (half a second) reports the
    // window upward — whether it re-queries depends on the committed
    // bucket count's density, so the journey waits for the query count to
    // go QUIET before marking: the drag's settle must not race the
    // "Refresh" commit below (a settle reading the stale bucket count
    // fires a redundant fan-out of its own).
    const box = await canvas1.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(
      box!.x + box!.width * 0.3,
      box!.y + box!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.6,
      box!.y + box!.height * 0.5,
      { steps: 10 },
    );
    await page.mouse.up();
    await page.waitForTimeout(600); // the settle's debounce (500ms)
    let quiet = seriesInputs.length;
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(400);
      if (seriesInputs.length === quiet) break;
      quiet = seriesInputs.length;
    }

    // "Refresh" commits the visible window explicitly — the state a pan
    // escapes (the 1 Hz fixture's queries saturate near the sample
    // interval, so panning the full-run overview is pinned at both edges;
    // only a committed narrower range gives a pan somewhere to escape TO).
    const reloadButton = plot.getByRole('button', {
      name: 'Refresh',
    });
    await expect(reloadButton).toBeEnabled();
    const mark = seriesInputs.length;
    await reloadButton.click();
    await expect
      .poll(() => seriesInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(mark + 2);
    const committed = seriesInputs[mark];
    expect(Date.parse(committed.from)).toBeGreaterThan(
      Date.parse(seriesInputs[0].from),
    );
    // Beat for the commit's in-place swap, so the pan starts from the
    // committed window.
    await page.waitForTimeout(400);

    // The marker rides any broadcast; it must survive the whole journey —
    // the pan's live follow AND the escape's commit are scale writes /
    // in-place swaps, never a rebuild.
    await canvas2.evaluate((el) => el.setAttribute('data-lens-follow', '1'));
    const t0 = await axisLabels(page);

    // Middle-drag RIGHT on row 1 (grab the paper): the window pans EARLIER
    // by the drag distance (canvas px mapped through the plot area — the
    // y-axis gutter makes it overshoot half the width slightly, which the
    // run-start clamp absorbs). The window leaves the committed range's
    // start: an escape.
    const box2 = await canvas1.boundingBox();
    expect(box2).not.toBeNull();
    await page.mouse.move(
      box2!.x + box2!.width * 0.3,
      box2!.y + box2!.height * 0.5,
    );
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(
      box2!.x + box2!.width * 0.8,
      box2!.y + box2!.height * 0.5,
      { steps: 10 },
    );
    await page.mouse.up({ button: 'middle' });

    // The escape re-query fans out: one query per row at the panned range.
    await expect
      .poll(() => seriesInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(mark + 4);
    await page.waitForTimeout(800);
    expect(seriesInputs.length, 'one query per row per settle, no more').toBe(
      mark + 4,
    );
    const panned = seriesInputs.slice(mark + 2);
    expect(panned).toHaveLength(2);
    expect(panned[0].from).toBe(panned[1].from);
    expect(panned[0].to).toBe(panned[1].to);
    // The window shifted EARLIER — drag-right is earlier in time, and both
    // edges land before the committed range's: the pan's direction, pinned
    // end-to-end (the unit suite pins the rate and the clamps).
    expect(Date.parse(panned[0].from)).toBeLessThan(
      Date.parse(committed.from),
    );
    expect(Date.parse(panned[0].to)).toBeLessThan(
      Date.parse(committed.to),
    );
    // Row 2's chart was never rebuilt — the marker rode the live follow.
    await expect(canvas2).toHaveAttribute('data-lens-follow', '1');
    // The axis follows the panned lens.
    const t1 = await waitForAxisChange(page, t0);
    expect(t1).not.toBe(t0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- CDR feedback #4: the deep drag-zoom follow-through -------------------

  test('a deep drag-zoom keeps the whole stack following — the lens rides every settle, past the density floor', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });
    const seriesInputs = captureSeries(page);

    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    const rowEgo = rowWithLegend(plot, 'ego');
    await expect(rowEgo).toHaveCount(1);
    const canvas1 = rowThrust.locator('canvas').first();
    const canvas2 = rowEgo.locator('canvas').first();
    await expect(canvas1).toBeVisible();
    await expect(canvas2).toBeVisible();
    await expect
      .poll(async () => (await axisLabels(page)) !== '', { timeout: 10_000 })
      .toBe(true);

    // The fixture's channels sample at 1 Hz, so once the first deep zoom
    // commits, the density floor caps BOTH rows at the sample interval and
    // every later gesture inside the queried range triggers no re-query.
    // The settle's VISUAL half must ride those gestures anyway — the
    // broadcast is a scale write, not a query — or the stack stops
    // following the moment the zooming row saturates (the CDR #4 defect:
    // "zoom too far on one plot and the other plots stop zooming in too").
    // The axis strip speaks the shared lens (D5), so it changes on every
    // settled gesture; the query count proves the deadband still holds.
    const box = await canvas1.boundingBox();
    expect(box).not.toBeNull();
    const drag = async (from: number, to: number) => {
      await page.mouse.move(
        box!.x + box!.width * from,
        box!.y + box!.height * 0.5,
      );
      await page.mouse.down();
      await page.mouse.move(box!.x + box!.width * to, box!.y + box!.height * 0.5, {
        steps: 10,
      });
      await page.mouse.up();
    };
    // The row's × disables while a load runs: its re-enable is the landing
    // marker — the first gesture's fan-out has committed by then.
    const removeButton = rowThrust.getByRole('button', {
      name: 'Remove this row from the plot',
    });

    const t0 = await axisLabels(page);
    await drag(0.35, 0.55);
    await waitForAxisChange(page, t0);
    // The × re-enables on the landing: the fan-out has committed, and the
    // axis has settled on the committed lens — the stable reference the
    // deeper gestures are measured against (any later axis change is that
    // gesture's settle, nothing else).
    await expect(removeButton).toBeEnabled();
    const t1 = await axisLabels(page);
    const mark = seriesInputs.length;

    // Two more gestures going DEEPER: each settle must move the shared
    // lens (the axis speaks it) even though neither row can resolve a
    // finer window anymore.
    await drag(0.4, 0.5);
    const t2 = await waitForAxisChange(page, t1);
    await drag(0.45, 0.5);
    const t3 = await waitForAxisChange(page, t2);
    expect(t3).not.toBe(t2);

    // Saturated gestures burn no query — the deadband's discipline is
    // untouched; only the visual half went unconditional.
    await page.waitForTimeout(800);
    expect(seriesInputs.length, 'no re-query past the density floor').toBe(mark);

    // Row 2's chart was never rebuilt — the follow-through is a scale
    // write riding the broadcast, not a recreation.
    await expect(canvas2).toBeVisible();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- CDR feedback #2: the plot-area alignment ------------------------------

  test('the plot areas of every row start at the same x — the y-axis band is fixed', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });

    // The unit-carrying row beside the unit-less one: uPlot reserves a
    // 30px band for an axis LABEL, so a conditional unit label would
    // start the labeled row's plot area right of the unlabeled one's —
    // the rows' plot areas and gridlines must line up (CDR #2), and the
    // band must not vary with the tick/unit chrome at all.
    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    const rowEgo = rowWithLegend(plot, 'ego');
    await expect(rowEgo).toHaveCount(1);
    await expect(rowThrust.locator('canvas').first()).toBeVisible();
    await expect(rowEgo.locator('canvas').first()).toBeVisible();

    // The y-axis band is uPlot's .u-axis div (the row's x axis is
    // collapsed to size 0, so no other div exists in row mode); its right
    // edge IS the plot area's left edge, relative to the uPlot wrap.
    const offsets = await page.evaluate(() => {
      const found: number[] = [];
      document.querySelectorAll('[data-row-id]').forEach((row) => {
        const wrap = row.querySelector('.uplot');
        const axis = row.querySelector('.uplot .u-axis');
        if (!(wrap instanceof HTMLElement) || !(axis instanceof HTMLElement)) {
          return;
        }
        found.push(axis.getBoundingClientRect().right - wrap.getBoundingClientRect().left);
      });
      return found;
    });
    expect(offsets).toHaveLength(2);
    expect(offsets[0], 'both plot areas start at the same x').toBe(offsets[1]);
    expect(offsets[0]).toBeGreaterThan(0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- CDR item 9: the three panes' header borders align ---------------------

  test('the plot toolbar, the inspector title, and the tree header share one height — their borders align', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });

    // The three header bars, each anchored by a stable child and measured
    // at its bar (the closest div): the tree's titled bar ("Run Data"),
    // the inspector's title, and the plot toolbar (anchored on Snapshot —
    // right-aligned since the toolbar rework, stable across it).
    const barBox = async (anchor: Locator) =>
      anchor.evaluate((el) => {
        const bar = el.closest('div');
        if (!(bar instanceof HTMLElement)) throw new Error('no header bar');
        const r = bar.getBoundingClientRect();
        return { top: r.top, height: r.height };
      });
    const treeBar = await barBox(
      page.getByRole('heading', { name: 'Run Data' }),
    );
    const inspectorBar = await barBox(
      page.getByText('Inspector', { exact: true }),
    );
    const toolbarBar = await barBox(
      plot.getByRole('button', { name: 'Snapshot', exact: true }),
    );

    // One header height across the three panes: the tops coincide and the
    // heights match, so the borders run horizontally through all three.
    expect(inspectorBar.top).toBeCloseTo(treeBar.top, 0);
    expect(toolbarBar.top).toBeCloseTo(treeBar.top, 0);
    expect(inspectorBar.height).toBeCloseTo(treeBar.height, 0);
    expect(toolbarBar.height).toBeCloseTo(treeBar.height, 0);

    // The tree header is a titled bar carrying the Add-run control, and the
    // filter sits below it, always visible (type="search" keeps the native
    // clear ×).
    await expect(
      page.getByRole('button', { name: 'Add run to explore' }),
    ).toBeVisible();
    await expect(
      page.getByLabel('Filter runs and channels'),
    ).toBeVisible();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- row-expand: focus mode (D6) -------------------------------------------

  test('expand fills a row and collapses the others; restore returns the stack; axe in focus mode', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });

    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    const rowEgo = rowWithLegend(plot, 'ego');
    await expect(rowEgo).toHaveCount(1);
    await expect(rowThrust.locator('canvas').first()).toBeVisible();
    await expect(rowEgo.locator('canvas').first()).toBeVisible();

    // Expand row 1: it fills the plot area (the control now offers Restore,
    // announced via aria-expanded); row 2 collapses to a header strip —
    // name + expand control + remove, no chart.
    await rowThrust
      .getByRole('button', { name: 'Expand this row to full height' })
      .click();
    const restore = rowThrust.getByRole('button', {
      name: 'Restore the row stack',
    });
    await expect(restore).toBeVisible();
    await expect(restore).toHaveAttribute('aria-expanded', 'true');
    await expect(rowThrust.locator('canvas').first()).toBeVisible();
    await expect(
      rowEgo.getByRole('button', { name: 'Expand ego to full height' }),
    ).toBeVisible();
    await expect(rowEgo.locator('canvas')).toHaveCount(0);
    await expect(
      rowEgo.getByRole('button', { name: 'Remove this row from the plot' }),
    ).toBeVisible();

    // The design's a11y gate for focus mode.
    await expectNoViolations(page, 'explore focus mode');

    // Restore: the stack returns — both rows chart again, no strips left.
    await restore.click();
    await expect(
      rowThrust.getByRole('button', {
        name: 'Expand this row to full height',
      }),
    ).toBeVisible();
    await expect(rowEgo.locator('canvas').first()).toBeVisible();
    await expect(
      plot.getByRole('button', { name: 'Expand ego to full height' }),
    ).toHaveCount(0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- row-arrange: drag reorder (amendment A1) -------------------------------

  test('dragging a row legend above another reorders the stack', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });

    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    const rowThrust = rowWithLegend(plot, 'thrust (lbf)');
    await expect(rowThrust).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    const rowEgo = rowWithLegend(plot, 'ego');
    await expect(rowEgo).toHaveCount(1);
    await expect(rowThrust.locator('canvas').first()).toBeVisible();
    await expect(rowEgo.locator('canvas').first()).toBeVisible();

    const idsBefore = await plot
      .locator('[data-row-id]')
      .evaluateAll((els) => els.map((el) => el.dataset.rowId));
    expect(idsBefore).toHaveLength(2);
    const [idThrust, idEgo] = idsBefore;

    // The legend column is the reorder drag surface: press it clear of the
    // row's buttons, move past the 4px threshold, and hover the target's
    // UPPER half (the insertion line shows the drop half).
    const handle = rowEgo.locator('[data-reorder-handle]');
    await expect(handle).toHaveAttribute('data-reorder-handle', 'true');
    const handleBox = await handle.boundingBox();
    const row1Box = await rowThrust.boundingBox();
    expect(handleBox).not.toBeNull();
    expect(row1Box).not.toBeNull();

    await page.mouse.move(
      handleBox!.x + 30,
      handleBox!.y + handleBox!.height * 0.6,
    );
    await page.mouse.down();
    await page.mouse.move(
      handleBox!.x + 50,
      handleBox!.y + handleBox!.height * 0.6 - 20,
      { steps: 3 },
    );
    // The dragged row dims while the gesture lives.
    await expect(rowEgo).toHaveClass(/opacity-50/);
    await page.mouse.move(
      row1Box!.x + 60,
      row1Box!.y + row1Box!.height * 0.25,
      { steps: 8 },
    );
    await expect(rowThrust.locator('[data-insert-edge="top"]')).toBeVisible();
    await page.mouse.up();

    // The order swapped — and the plots moved intact (keyed DOM move, no
    // rebuild): both rows keep their canvases, the legends follow.
    const idsAfter = await plot
      .locator('[data-row-id]')
      .evaluateAll((els) => els.map((el) => el.dataset.rowId));
    expect(idsAfter).toEqual([idEgo, idThrust]);
    await expect(rowEgo.locator('canvas').first()).toBeVisible();
    await expect(rowThrust.locator('canvas').first()).toBeVisible();
    expect((await rowEgo.textContent()) ?? '').toContain('ego');

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- row-query: the per-row query shape (D7) ---------------------------------

  test('two rows query as one series request each — per-row shape, no flat-set query', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);

    // Capture every GraphQL operation name plus every series input — the
    // fan-out must ride the EXISTING series operation, one query per row.
    const seriesInputs: SeriesInput[] = [];
    const opNames = new Set<string>();
    page.on('request', (req) => {
      const body = req.postData();
      if (!body) return;
      let parsed: {
        operationName?: string;
        query?: string;
        variables?: { input?: SeriesInput };
      };
      try {
        parsed = JSON.parse(body);
      } catch {
        return;
      }
      const name =
        parsed.operationName ??
        parsed.query?.match(/(?:query|mutation)\s+(\w+)/)?.[1] ??
        '';
      if (name) opNames.add(name);
      if (body.includes('series(input') && parsed.variables?.input) {
        seriesInputs.push(parsed.variables.input);
      }
    });

    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });
    const status = page.getByRole('status');

    const { runChannels } = await gql<{
      runChannels: { id: string; name: string }[];
    }>(
      page.request,
      'query($runId: ID!) { runChannels(runId: $runId) { id name } }',
      { runId: runA.id },
    );
    const thrustId = runChannels.find((c) => c.name === 'thrust')!.id;
    const egoId = runChannels.find((c) => c.name === 'ego')!.id;

    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    await expect(rowWithLegend(plot, 'thrust (lbf)')).toHaveCount(1);
    await expect(status).toContainText('Added thrust to plot');
    await addChannelByKey(page, runA.id, /^ego$/);
    await expect(rowWithLegend(plot, 'ego')).toHaveCount(1);
    await expect(status).toContainText('Added ego to plot');

    // The first add queried row 1 alone; the second add re-queried BOTH rows
    // — one query each, at the shared range.
    expect(seriesInputs.length).toBeGreaterThanOrEqual(3);
    const lastTwo = seriesInputs.slice(-2);
    expect(lastTwo[0].from).toBe(lastTwo[1].from);
    expect(lastTwo[0].to).toBe(lastTwo[1].to);
    const channelSets = lastTwo.map((q) => [...q.channelIds].sort());
    expect(channelSets).toContainEqual([thrustId]);
    expect(channelSets).toContainEqual([egoId]);
    // No query ever carried the flat set — the row is the query unit.
    for (const q of seriesInputs) {
      const hasBoth =
        q.channelIds.includes(thrustId) && q.channelIds.includes(egoId);
      expect(hasBoth, 'no query carries the flat set').toBe(false);
    }
    // The row stack adds no new GraphQL operation: the tree's own reads
    // and the existing series query are the whole surface — plus the
    // annotations slice's tag feeds (one Annotations query per plotted
    // run, the markers' data source; the tag-mode toggle is off here, so
    // it is the feeds alone) and the inspector's Offenses section (one
    // RunReviewOffenses query for the inspected run — amendment A3:
    // focusing a channel to plot it also selects it, so its run is
    // inspected and its offenses read). The nav's Me read rides along
    // (the Admin tab's visibility — the admin surface's only addition).
    const allowed = new Set([
      'Runs',
      'Run',
      'RunStreams',
      'RunChannels',
      'Series',
      'Annotations',
      'RunReviewOffenses',
      'Me',
    ]);
    for (const name of opNames) {
      expect(allowed.has(name), `unexpected GraphQL operation: ${name}`).toBe(
        true,
      );
    }
    expect(opNames.has('Series')).toBe(true);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  // --- CDR item 14: the run navigator -----------------------------------------

  test('the run navigator brush pans the window; the commit rides the shared path and the stack follows', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await gotoExplore(page);
    await expandRun(page, runA);
    const plot = page.getByRole('region', { name: 'Plot' });

    // Hidden on an empty stack: no plotted range to navigate.
    await expect(page.getByTestId('run-navigator')).toHaveCount(0);

    const seriesInputs = captureSeries(page);
    await addChannelByKey(page, runA.id, /thrust \(lbf\)/);
    await expect(rowWithLegend(plot, 'thrust (lbf)')).toHaveCount(1);
    await addChannelByKey(page, runA.id, /^ego$/);
    await expect(rowWithLegend(plot, 'ego')).toHaveCount(1);
    await expect
      .poll(async () => (await axisLabels(page)) !== '', { timeout: 10_000 })
      .toBe(true);

    const track = page.getByTestId('run-navigator-track');
    const brush = page.getByTestId('run-navigator-brush');
    await expect(page.getByTestId('run-navigator')).toBeVisible();

    // The unzoomed brush spans the full track (the window IS the full run).
    const trackBox = await track.boundingBox();
    expect(trackBox).not.toBeNull();
    const brushBox0 = await brush.boundingBox();
    expect(brushBox0!.width).toBeGreaterThan(trackBox!.width - 8);

    // The window stamp sits in the strip's left gutter, right-aligned to
    // the track's left edge — never on top of the track.
    const stampBox = await page
      .getByTestId('run-navigator-stamp')
      .boundingBox();
    expect(stampBox).not.toBeNull();
    expect(stampBox!.x + stampBox!.width).toBeLessThanOrEqual(
      trackBox!.x + 0.5,
    );
    expect(stampBox!.x).toBeLessThan(trackBox!.x - 20);

    // Zoom In (the shared path — the lens commits synchronously): the
    // brush narrows to the middle half of the run.
    await plot.getByRole('button', { name: 'Zoom In' }).click();
    await expect
      .poll(
        async () => (await brush.boundingBox())!.width < trackBox!.width - 20,
        { timeout: 5_000 },
      )
      .toBe(true);

    // Wait for the query count to go QUIET before marking: the zoom's
    // re-query (the 1 Hz fixture's first deep zoom escapes the pixel-capped
    // buckets) must not race the pan below.
    let quiet = seriesInputs.length;
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(400);
      if (seriesInputs.length === quiet) break;
      quiet = seriesInputs.length;
    }

    const t0 = await axisLabels(page);
    const mark = seriesInputs.length;
    // The zoom's committed range: the pan's escape reference.
    const zoomedFrom = seriesInputs[mark - 1].from;
    const brushBefore = await brush.boundingBox();

    // Drag the brush body RIGHT: the window pans LATER — the bar moves
    // WITH the pointer. The window's span equals the committed range's,
    // so the panned range pokes past the fetched window's far edge — the
    // commit rides the shared path's escape re-query.
    const brushBox = await brush.boundingBox();
    await page.mouse.move(
      brushBox!.x + brushBox!.width / 2,
      brushBox!.y + brushBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      brushBox!.x + brushBox!.width / 2 + 60,
      brushBox!.y + brushBox!.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();

    // The commit lands the panned lens: the axis strip speaks it.
    await waitForAxisChange(page, t0);
    // The brush moved with the window (drag right → later → right,
    // WITH the pointer).
    const brushAfter = await brush.boundingBox();
    expect(brushAfter!.x).toBeGreaterThan(brushBefore!.x + 20);

    // The escape re-query fans out: one query per row at the panned range,
    // later than the zoom's committed range.
    await expect
      .poll(() => seriesInputs.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(mark + 2);
    await page.waitForTimeout(800);
    const panned = seriesInputs.slice(mark);
    expect(panned.length).toBeGreaterThanOrEqual(2);
    expect(panned[0].from).toBe(panned[1].from);
    expect(panned[0].to).toBe(panned[1].to);
    expect(Date.parse(panned[0].from)).toBeGreaterThan(Date.parse(zoomedFrom));

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });
});
