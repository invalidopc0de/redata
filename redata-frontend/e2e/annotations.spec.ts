import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  AUTH_STATE,
  createRun,
  deleteRunById,
  rowWithLegend,
  scopeRuns,
  uniqueName,
  uploadAndWaitComplete,
  watchConsoleErrors,
} from './helpers';

// The annotations slice's journeys (docs/design/annotations/design.md,
// REQ-ann.*): the tag-mode placement gestures (point + span, with the
// server's rejections visible), the inspector's Tags list bringing the
// anchor into view, the channel-link visibility rule (D5), and the
// snapshot's frozen tag set (REQ-ann.snapshot — capture embeds, replay
// renders the frozen set and NEVER queries the live table).
//
// Driven by the committed telemetry fixture (timestamp + thrust [lbf] +
// ego, 600 rows at 1s intervals). Prerequisite: a running reData instance
// with timeseries configured.

test.describe.configure({ timeout: 180_000 });

const SNAPSHOT_URL_RE = /\/explore\/snapshot\/[a-z0-9]+/;

test.describe('annotations (tags)', () => {
  let run: { id: string; name: string };
  const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
    try {
      const name = uniqueName('e2e annot');
      const id = await createRun(api, name);
      await uploadAndWaitComplete(api, id);
      run = { id, name };
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
    try {
      if (run) await deleteRunById(api, run.id);
    } finally {
      await api.dispose();
    }
  });

  /** /explore with the fixture run in scope, one channel plotted. */
  async function gotoExploreWithRow(page: Page): Promise<Locator> {
    await page.goto('/explore');
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    await scopeRuns(page, [run.name]);
    await page
      .getByRole('tree', { name: 'Runs and telemetry channels' })
      .getByRole('treeitem', { name: run.name })
      .getByRole('button', { name: `Expand ${run.name}` })
      .click();
    await page
      .locator(`#group-run-${run.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .focus();
    await page.keyboard.press('Enter');
    const row = rowWithLegend(
      page.getByRole('region', { name: 'Plot' }),
      'thrust (lbf)',
    );
    await expect(row).toHaveCount(1);
    await expect(row.locator('canvas').first()).toBeVisible();
    return row;
  }

  /** The toolbar's Annotate toggle: the tag-mode MODE is global — one
   *  aria-pressed switch in the toolbar; the placement gestures stay on
   *  the row canvases. */
  function tagModeButton(page: Page): Locator {
    return page.getByRole('button', { name: 'Annotate' });
  }

  /** The placement form's dialog. */
  function tagDialog(page: Page): Locator {
    return page.getByRole('dialog', { name: /New tag|Edit tag/ });
  }

  /** A marker by its tag name (points and spans both carry it). */
  function markerNamed(row: Locator, name: string): Locator {
    return row.locator(`[data-tag-name="${name}"]`);
  }

  test('tag mode places a point and a span; invalid placements are rejected with a visible reason', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const row = await gotoExploreWithRow(page);
    const canvas = row.locator('canvas').first();

    // The mode toggle: aria-pressed, and while on the plot's click/drag
    // are the placement gestures (the overlay captures).
    const toggle = tagModeButton(page);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    // A CLICK places a POINT at the cursor's time. The canvas locator's
    // own click would fail its hit-test (the overlay sits on top while
    // the mode is on) — the coordinates go straight to the page. The
    // position is spread from the other journeys' placements: two points
    // at one instant cluster into a count badge (the PDR's fifth
    // decision), and these tests share one run's tag set.
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(
      box!.x + box!.width * 0.2,
      box!.y + box!.height * 0.5,
    );
    const dialog = tagDialog(page);
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'New tag' }),
    ).toBeVisible();

    // The rejection set is the server's (REQ-ann.create): an empty name
    // surfaces its reason verbatim in the form's error line.
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog.getByText('tag name must not be empty')).toBeVisible();

    await dialog.getByLabel('Name', { exact: true }).fill('max Q');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    // The marker: a tick + flag at the anchor (a point — no span band).
    await expect(markerNamed(row, 'max Q')).toHaveCount(1);
    await expect(markerNamed(row, 'max Q')).toHaveAttribute(
      'aria-label',
      /^Tag max Q at /,
    );

    // A DRAG places a SPAN from drag-start to drag-end.
    await page.mouse.move(
      box!.x + box!.width * 0.55,
      box!.y + box!.height * 0.5,
    );
    await page.mouse.down();
    await page.mouse.move(
      box!.x + box!.width * 0.75,
      box!.y + box!.height * 0.5,
      {
        steps: 8,
      },
    );
    await page.mouse.up();
    await expect(dialog).toBeVisible();

    // The span form rejects invalid input too (the same error line).
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog.getByText('tag name must not be empty')).toBeVisible();

    await dialog.getByLabel('Name', { exact: true }).fill('window');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    // The span band: its label carries the span shape.
    await expect(markerNamed(row, 'window')).toHaveCount(1);
    await expect(markerNamed(row, 'window')).toHaveAttribute(
      'aria-label',
      /^Tag window, span from .+ to .+$/,
    );

    // Off-mode, the plot keeps its shipped gestures: a click no longer
    // opens the form (the overlay stopped capturing).
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.mouse.click(
      box!.x + box!.width * 0.4,
      box!.y + box!.height * 0.5,
    );
    await expect(dialog).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  });

  test('selecting a tag in the list brings its anchor into view — clamped at the run edge', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const row = await gotoExploreWithRow(page);
    const canvas = row.locator('canvas').first();

    // Place a point off-centre, then select it from the inspector's list:
    // the shared lens jumps to a window centred on the anchor (the
    // navigator's jump semantics — REQ-ann.view's "bring into view").
    // The position spreads from the other journeys' placements (one
    // run's tag set is shared across the file).
    await tagModeButton(page).click();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(
      box!.x + box!.width * 0.38,
      box!.y + box!.height * 0.5,
    );
    const dialog = tagDialog(page);
    await dialog.getByLabel('Name', { exact: true }).fill('early');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    const marker = markerNamed(row, 'early');
    await expect(marker).toHaveCount(1);
    await tagModeButton(page).click(); // mode off for the rest

    // The inspector's Tags section: select the run in the tree.
    await page
      .getByRole('tree', { name: 'Runs and telemetry channels' })
      .getByRole('treeitem', { name: run.name })
      .click();
    const list = page.getByTestId('tag-list');
    await expect(list).toBeVisible();
    const entry = list.locator('li', { hasText: 'early' });
    await expect(entry).toBeVisible();

    // The marker starts off-centre (the click was at ~32% of the plot).
    const layer = row.locator('[data-tag-layer]');
    await expect(layer).toBeVisible();
    const before = await marker.boundingBox();
    const layerBox = await layer.boundingBox();
    expect(before).not.toBeNull();
    expect(layerBox).not.toBeNull();
    const beforeCenter = before!.x + before!.width / 2;
    const layerCenter = layerBox!.x + layerBox!.width / 2;
    expect(Math.abs(beforeCenter - layerCenter)).toBeGreaterThan(
      layerBox!.width * 0.05,
    );

    // Zoom in first (the 'i' hotkey — ×2 about the window centre): the
    // clamped jump keeps the current span, and a FULL-span window is
    // already the clamp (the navigator's jump has nowhere to move), so
    // the journey zooms to make "bring into view" meaningful. The marker
    // rides the lens.
    await page.keyboard.press('i');
    await expect
      .poll(
        async () => {
          const after = await marker.boundingBox();
          if (after === null) return false;
          return (
            Math.abs(after.x + after.width / 2 - beforeCenter) >
            layerBox!.width * 0.05
          );
        },
        { timeout: 10_000 },
      )
      .toBe(true);

    // Select the list entry: the lens jumps, the anchor centres.
    await entry.locator('[data-tag-select]').click();
    await expect
      .poll(
        async () => {
          const after = await marker.boundingBox();
          if (after === null) return false;
          const afterCenter = after.x + after.width / 2;
          return Math.abs(afterCenter - layerCenter) < layerBox!.width * 0.06;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    // The entry carries the selection (aria-pressed).
    await expect(entry.locator('[data-tag-select]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // The clamp (CR-ann-2): an edge-anchored tag clamps at the run's edge
    // instead of the window escaping it. Place a point near the CURRENT
    // window's left edge, select it, and the navigator's brush pins to the
    // track's left edge — the unclamped jump would centre the tag and
    // leave the brush off-track.
    await tagModeButton(page).click();
    await page.mouse.click(
      layerBox!.x + layerBox!.width * 0.02,
      layerBox!.y + layerBox!.height * 0.5,
    );
    await dialog.getByLabel('Name', { exact: true }).fill('edge');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    const edgeMarker = markerNamed(row, 'edge');
    await expect(edgeMarker).toHaveCount(1);
    await tagModeButton(page).click(); // mode off

    const edgeEntry = list.locator('li', { hasText: 'edge' });
    await expect(edgeEntry).toBeVisible();
    await edgeEntry.locator('[data-tag-select]').click();

    const track = page.getByTestId('run-navigator-track');
    const brush = page.getByTestId('run-navigator-brush');
    await expect
      .poll(
        async () => {
          const trackBox = await track.boundingBox();
          const brushBox = await brush.boundingBox();
          if (trackBox === null || brushBox === null) return false;
          return Math.abs(brushBox.x - trackBox.x) <= 8;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    // The edge tag stays visible — clamped, not clipped away.
    await expect(edgeMarker).toHaveCount(1);

    expect(consoleErrors).toEqual([]);
  });

  test('a channel-linked tag follows its channel: the per-channel toggle hides it, run-level tags stay', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    await page.goto('/explore');
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    await scopeRuns(page, [run.name]);
    await page
      .getByRole('tree', { name: 'Runs and telemetry channels' })
      .getByRole('treeitem', { name: run.name })
      .getByRole('button', { name: `Expand ${run.name}` })
      .click();
    // Two channels, two rows (the keyboard add starts its own row — the
    // row-stack suite's idiom): the second add waits for the first row's
    // chart, or it lands inside the first add's busy window and the
    // plot-notice guard rejects it.
    await page
      .locator(`#group-run-${run.id}`)
      .getByRole('treeitem', { name: /thrust \(lbf\)/ })
      .focus();
    await page.keyboard.press('Enter');
    const thrustRow = rowWithLegend(
      page.getByRole('region', { name: 'Plot' }),
      'thrust (lbf)',
    );
    await expect(thrustRow).toHaveCount(1);
    await expect(thrustRow.locator('canvas').first()).toBeVisible();
    await page
      .locator(`#group-run-${run.id}`)
      .getByRole('treeitem', { name: /^ego$/ })
      .focus();
    await page.keyboard.press('Enter');
    // Wait for the SECOND row's chart: the add commits the row and
    // reflows the stack, and measuring the thrust canvas before the
    // reflow lands would capture the one-row geometry — the placement
    // click would then fall into the wrong row.
    const egoRow = rowWithLegend(
      page.getByRole('region', { name: 'Plot' }),
      'ego',
    );
    await expect(egoRow).toHaveCount(1);
    await expect(egoRow.locator('canvas').first()).toBeVisible();
    const row = thrustRow;
    await expect(row.locator('canvas').first()).toBeVisible();
    const canvas = row.locator('canvas').first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    // A channel-linked tag (thrust) and a run-level tag. The positions
    // spread from the other journeys' placements (one run's tag set is
    // shared across the file — same-instant points cluster into one
    // badge).
    await tagModeButton(page).click();
    await page.mouse.click(
      box!.x + box!.width * 0.8,
      box!.y + box!.height * 0.5,
    );
    let dialog = tagDialog(page);
    await dialog.getByLabel('Name', { exact: true }).fill('linked');
    await dialog.getByRole('combobox', { name: 'Channel' }).click();
    await page.getByRole('option', { name: 'thrust', exact: true }).click();
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    await expect(markerNamed(row, 'linked')).toHaveCount(1);

    await page.mouse.click(
      box!.x + box!.width * 0.6,
      box!.y + box!.height * 0.5,
    );
    dialog = tagDialog(page);
    await dialog.getByLabel('Name', { exact: true }).fill('runlevel');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    await expect(markerNamed(row, 'runlevel')).toHaveCount(1);
    await tagModeButton(page).click(); // mode off

    // The per-channel toggle hides the channel — and its linked tags go
    // with it (D5). The run-level tag stays.
    await row
      .getByRole('button', { name: 'Hide thrust (lbf) from the plot' })
      .click();
    await expect(markerNamed(row, 'linked')).toHaveCount(0);
    await expect(markerNamed(row, 'runlevel')).toHaveCount(1);

    // Showing the channel brings its tags back.
    await row
      .getByRole('button', { name: 'Show thrust (lbf) in the plot' })
      .click();
    await expect(markerNamed(row, 'linked')).toHaveCount(1);
    await expect(markerNamed(row, 'runlevel')).toHaveCount(1);

    expect(consoleErrors).toEqual([]);
  });

  test('a snapshot freezes the tags: post-capture tags show live but never in replay', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const row = await gotoExploreWithRow(page);
    const canvas = row.locator('canvas').first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    // Tag BEFORE the capture: it rides into the frozen set. The positions
    // spread from the other journeys' placements (one run's tag set is
    // shared across the file — same-instant points cluster into one
    // badge).
    await tagModeButton(page).click();
    await page.mouse.click(
      box!.x + box!.width * 0.45,
      box!.y + box!.height * 0.5,
    );
    let dialog = tagDialog(page);
    await dialog.getByLabel('Name', { exact: true }).fill('before');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    await expect(markerNamed(row, 'before')).toHaveCount(1);
    await tagModeButton(page).click(); // mode off

    // One-click capture: the link arrives via the clipboard (the
    // plot-link suite's idiom).
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], {
        origin: baseURL,
      });
    await page
      .getByRole('region', { name: 'Plot' })
      .getByRole('button', { name: 'Snapshot', exact: true })
      .click();
    await expect(page.getByRole('status')).toContainText('Snapshot created');
    const url = await page.evaluate(() => navigator.clipboard.readText());
    expect(url).toMatch(SNAPSHOT_URL_RE);

    // Tag AFTER the capture: the live session shows it (the feeds refetch
    // on the mutation's revision bump).
    await tagModeButton(page).click();
    await page.mouse.click(
      box!.x + box!.width * 0.9,
      box!.y + box!.height * 0.5,
    );
    dialog = tagDialog(page);
    await dialog.getByLabel('Name', { exact: true }).fill('after');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    await expect(markerNamed(row, 'before')).toHaveCount(1);
    await expect(markerNamed(row, 'after')).toHaveCount(1);
    await tagModeButton(page).click(); // mode off

    // The replay: a seeded session renders the frozen set and NEVER
    // queries the live table (REQ-ann.snapshot). The request capture
    // starts HERE — every annotations query from the navigation on is a
    // violation.
    const annotationQueries: string[] = [];
    page.on('request', (req) => {
      const body = req.postData();
      if (body?.includes('annotations(runId')) annotationQueries.push(body);
    });
    await page.goto(url);
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    const seededRow = rowWithLegend(
      page.getByRole('region', { name: 'Plot' }),
      'thrust (lbf)',
    );
    await expect(seededRow).toHaveCount(1);
    await expect(seededRow.locator('canvas').first()).toBeVisible();

    // The frozen set: 'before' renders, 'after' does not.
    await expect(markerNamed(seededRow, 'before')).toHaveCount(1);
    await expect(markerNamed(seededRow, 'after')).toHaveCount(0);

    // The Tags list agrees (the list is authoritative): select the run.
    await page
      .getByRole('tree', { name: 'Runs and telemetry channels' })
      .getByRole('treeitem', { name: run.name })
      .click();
    const list = page.getByTestId('tag-list');
    await expect(list).toBeVisible();
    await expect(list.locator('li', { hasText: 'before' })).toHaveCount(1);
    await expect(list.locator('li', { hasText: 'after' })).toHaveCount(0);
    // Replay is read-only for tags: no management surface (a tag created
    // in a replay session would violate the freeze).
    await expect(page.getByRole('button', { name: /^Edit tag / })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole('button', { name: /^Delete tag / }),
    ).toHaveCount(0);
    // And no Annotate toggle: placement is off in replay.
    await expect(tagModeButton(page)).toHaveCount(0);

    // The seeded session never queried the live tag table. Settle window:
    // a leaked query would have gone out with the seed's render.
    await page.waitForTimeout(1500);
    expect(
      annotationQueries,
      `live tag queries leaked: ${annotationQueries.join(' | ')}`,
    ).toEqual([]);

    expect(consoleErrors).toEqual([]);
  });

  test('the list deletes a tag: the confirm removes the marker and the entry', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const row = await gotoExploreWithRow(page);
    const layer = row.locator('[data-tag-layer]');
    await expect(layer).toBeVisible();
    const layerBox = await layer.boundingBox();
    expect(layerBox).not.toBeNull();

    // Place a tag to delete — layer-relative, so the anchor lands at a
    // known fraction of the window. The position spreads from the other
    // journeys' placements (one run's tag set is shared across the file).
    await tagModeButton(page).click();
    await page.mouse.click(
      layerBox!.x + layerBox!.width * 0.65,
      layerBox!.y + layerBox!.height * 0.5,
    );
    const dialog = tagDialog(page);
    await dialog.getByLabel('Name', { exact: true }).fill('doomed');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    await expect(markerNamed(row, 'doomed')).toHaveCount(1);
    await tagModeButton(page).click(); // mode off

    // The inspector's list is the management surface (D6): select the run,
    // then Delete on the entry.
    await page
      .getByRole('tree', { name: 'Runs and telemetry channels' })
      .getByRole('treeitem', { name: run.name })
      .click();
    const list = page.getByTestId('tag-list');
    await expect(list).toBeVisible();
    const entry = list.locator('li', { hasText: 'doomed' });
    await expect(entry).toBeVisible();
    await entry.getByRole('button', { name: 'Delete tag doomed' }).click();

    // The destructive confirm (D6 / REQ-ann.manage): permanent, named,
    // Cancel the safe action — Delete confirms.
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('doomed');
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(confirm).toBeHidden();

    // The marker and the list entry are gone (the revision bump refetches
    // every feed).
    await expect(markerNamed(row, 'doomed')).toHaveCount(0);
    await expect(list.locator('li', { hasText: 'doomed' })).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  });

  test('a marker click off tag mode opens the popover; Edit prefills the form', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const row = await gotoExploreWithRow(page);
    const layer = row.locator('[data-tag-layer]');
    await expect(layer).toBeVisible();
    const layerBox = await layer.boundingBox();
    expect(layerBox).not.toBeNull();

    // Place a tag, then leave tag mode: off-mode, a click at a marker's
    // position still selects and opens the popover (D4) — the decoration
    // itself is pointer-events-none (the round-2 rule), so the click
    // resolves by geometry at the document level. The position spreads
    // from the other journeys' placements.
    await tagModeButton(page).click();
    await page.mouse.click(
      layerBox!.x + layerBox!.width * 0.2,
      layerBox!.y + layerBox!.height * 0.5,
    );
    const dialog = tagDialog(page);
    await dialog.getByLabel('Name', { exact: true }).fill('popper');
    await dialog.getByRole('button', { name: 'Place tag' }).click();
    await expect(dialog).toBeHidden();
    await expect(markerNamed(row, 'popper')).toHaveCount(1);
    await tagModeButton(page).click(); // mode off

    // The marker click: select + the popover at the anchor. The click
    // goes to the marker's coordinates — landing on the canvas beneath
    // the transparent decoration — and the overlay's geometry resolution
    // opens the popover.
    const markerBox = await markerNamed(row, 'popper').boundingBox();
    expect(markerBox).not.toBeNull();
    await page.mouse.click(
      markerBox!.x + markerBox!.width / 2,
      markerBox!.y + markerBox!.height / 2,
    );
    const popover = row.locator('[data-tag-popover]');
    await expect(popover).toBeVisible();
    await expect(popover).toContainText('popper');

    // Edit: the placement form opens prefilled with the tag (D6 — one form
    // for both modes; the channel link is immutable after placement).
    await popover.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'Edit tag' }),
    ).toBeVisible();
    await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue(
      'popper',
    );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    expect(consoleErrors).toEqual([]);
  });

  test('the overlay never captures gestures or focus: Cmd+drag across a band zooms, middle-drag pans, the tab order skips it', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const row = await gotoExploreWithRow(page);

    // The band to gesture over: the span the first journey placed (the
    // journeys share one run's tag set).
    const band = markerNamed(row, 'window');
    await expect(band).toHaveCount(1);
    const bandBox = await band.boundingBox();
    expect(bandBox).not.toBeNull();

    const track = page.getByTestId('run-navigator-track');
    const brush = page.getByTestId('run-navigator-brush');
    await expect(track).toBeVisible();
    const trackBox = await track.boundingBox();
    const brushFull = await brush.boundingBox();
    expect(trackBox).not.toBeNull();
    expect(brushFull).not.toBeNull();
    // Full window to start: the brush spans the track.
    expect(brushFull!.width / trackBox!.width).toBeGreaterThan(0.9);

    const bandY = bandBox!.y + bandBox!.height / 2;

    // Cmd+drag ACROSS THE BAND zooms to the range: the band is
    // pointer-events-none, so the gesture lands on the canvas beneath
    // (uPlot's native cursor drag) instead of dying on the decoration.
    await page.keyboard.down('Meta');
    await page.mouse.move(bandBox!.x - 80, bandY);
    await page.mouse.down();
    await page.mouse.move(bandBox!.x + bandBox!.width + 80, bandY, {
      steps: 8,
    });
    await page.mouse.up();
    await page.keyboard.up('Meta');

    // The window narrowed: the brush is now well short of the track.
    await expect
      .poll(
        async () => {
          const b = await brush.boundingBox();
          const t = await track.boundingBox();
          return b !== null && t !== null ? b.width / t.width : 0;
        },
        { timeout: 10_000 },
      )
      .toBeLessThan(0.8);

    // Middle-drag over the band PANS: the window (no longer full-range)
    // moves under the gesture, and the brush rides it.
    const before = await brush.boundingBox();
    expect(before).not.toBeNull();
    await page.mouse.move(bandBox!.x + bandBox!.width / 2, bandY);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(bandBox!.x + bandBox!.width / 2 - 100, bandY, {
      steps: 6,
    });
    await page.mouse.up({ button: 'middle' });
    const after = await brush.boundingBox();
    expect(after).not.toBeNull();
    expect(Math.abs(after!.x - before!.x)).toBeGreaterThan(2);

    // The tab order skips the overlay: no descendant of the marker layer
    // is focusable (no buttons, no tabindex) — the decorations hold no
    // focus at all.
    const focusableInLayer = await row
      .locator('[data-tag-layer]')
      .evaluateAll((els) =>
        els.filter((el) => {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') {
            return false;
          }
          if (el.tabIndex >= 0) return true;
          return (
            ['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(
              el.tagName,
            ) && !el.hasAttribute('disabled')
          );
        }).length,
      );
    expect(focusableInLayer).toBe(0);

    expect(consoleErrors).toEqual([]);
  });
});
