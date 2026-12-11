import fs from 'node:fs';
import path from 'node:path';
import {
  test,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  AUTH_STATE,
  FIXTURE_DIR,
  createRun,
  deleteRunById,
  expectNoViolations,
  rowWithLegend,
  scopeRuns,
  uniqueName,
  uploadAndWaitComplete,
  watchConsoleErrors,
} from './helpers';

// Covers the stream-hierarchy tree surfaces of docs/user-stories.md:
//   US-stream.hierarchy — the qualified-path channel tree: the trie merges
//     shared path segments into groups, marks each stream's boundary, and
//     lazy-loads a stream's channels when ITS boundary expands (D7/D11);
//     leaf labels are name + unit, never the row count.
//
// The fixture pair (multistream-imu/gps.parquet, one run, two streams
// sharing the "vehicle." prefix) drives the shape: run → `vehicle` group
// → `imu` / `gps` boundaries → accel / gyro (deg/s) / pos leaves. The
// upload/poll helpers are shared via helpers.ts.

// Uploads + ingest polling need more than the 30s default (two jobs).
test.describe.configure({ timeout: 180_000 });

const IMU_BYTES = fs.readFileSync(
  path.join(FIXTURE_DIR, 'multistream-imu.parquet'),
);
const GPS_BYTES = fs.readFileSync(
  path.join(FIXTURE_DIR, 'multistream-gps.parquet'),
);

test.describe('explore channel tree (stream hierarchy)', () => {
  let run: { id: string; name: string };
  const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({ baseURL, storageState: AUTH_STATE });
    try {
      const name = uniqueName('e2e tree streams');
      const id = await createRun(api, name);
      // One run, two streams: each file's reserved stream_id column names
      // its stream (D2); the run's table widens additively (D4).
      await uploadAndWaitComplete(
        api,
        id,
        'multistream-imu.parquet',
        IMU_BYTES,
      );
      await uploadAndWaitComplete(api, id, 'multistream-gps.parquet', GPS_BYTES);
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

  /** /explore with the fixture run scoped; the run expanded by default. */
  async function gotoTree(
    page: Page,
    expandRun = true,
  ): Promise<Locator> {
    await page.goto('/explore');
    await expect(
      page.getByRole('tree', { name: 'Runs and telemetry channels' }),
    ).toBeVisible();
    await scopeRuns(page, [run.name]);
    const tree = page.getByRole('tree', {
      name: 'Runs and telemetry channels',
    });
    if (expandRun) {
      await tree
        .getByRole('treeitem', { name: run.name })
        .getByRole('button', { name: `Expand ${run.name}` })
        .click();
      // The skeleton: the merged `vehicle` group (the shared prefix of
      // both stream labels).
      await tree.getByRole('treeitem', { name: /^vehicle$/ }).waitFor();
    }
    return tree;
  }

  const rowText = (page: Page) =>
    page.evaluate(
      () =>
        (document.activeElement as HTMLElement | null)?.textContent?.trim() ??
        '',
    );

  test('the qualified-path trie merges shared segments and marks stream boundaries', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const tree = await gotoTree(page);

    // Run → merged group (level 2) → both boundaries (level 3).
    const vehicle = tree.getByRole('treeitem', { name: /^vehicle$/ });
    await expect(vehicle).toHaveAttribute('aria-level', '2');
    await expect(vehicle).toHaveAttribute('aria-expanded', 'false');
    await vehicle.getByRole('button', { name: 'Expand vehicle' }).click();

    const imu = tree.getByRole('treeitem', { name: /^imu stream$/ });
    const gps = tree.getByRole('treeitem', { name: /^gps stream$/ });
    // The boundary mark is the sr-only " stream" suffix in the accessible
    // name (the waveform icon is aria-hidden).
    await expect(imu).toHaveAttribute('aria-level', '3');
    await expect(gps).toHaveAttribute('aria-level', '3');

    // Expand imu → its channels at level 4, labelled name + unit (D7 —
    // the anchored names also pin that NO row count rides along).
    await imu.getByRole('button', { name: 'Expand imu' }).click();
    await expect(
      tree.getByRole('treeitem', { name: /^accel$/ }),
    ).toHaveAttribute('aria-level', '4');
    await expect(
      tree.getByRole('treeitem', { name: /^gyro \(deg\/s\)$/ }),
    ).toBeVisible();
    // gps stays collapsed — its leaf is not rendered.
    await expect(
      tree.getByRole('treeitem', { name: /^pos$/ }),
    ).toHaveCount(0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('channels lazy-load per stream boundary — the run expand fetches none', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const tree = await gotoTree(page);

    // The run expand loaded the skeleton only: the merged group exists,
    // the boundaries sit under it (collapsed), and no channel row is
    // anywhere yet.
    const vehicle = tree.getByRole('treeitem', { name: /^vehicle$/ });
    await expect(vehicle).toBeVisible();
    await vehicle.getByRole('button', { name: 'Expand vehicle' }).click();
    await expect(
      tree.getByRole('treeitem', { name: /^imu stream$/ }),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^gps stream$/ }),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^accel$/ }),
    ).toHaveCount(0);
    await expect(
      tree.getByRole('treeitem', { name: /^gyro \(deg\/s\)$/ }),
    ).toHaveCount(0);
    await expect(
      tree.getByRole('treeitem', { name: /^pos$/ }),
    ).toHaveCount(0);

    // Expanding ONE boundary loads only its stream's channels; the
    // sibling's stay lazy until its own boundary expands.
    const imu = tree.getByRole('treeitem', { name: /^imu stream$/ });
    await imu.getByRole('button', { name: 'Expand imu' }).click();
    await expect(
      tree.getByRole('treeitem', { name: /^accel$/ }),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^gyro \(deg\/s\)$/ }),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^pos$/ }),
    ).toHaveCount(0);
    await expect(
      tree.getByRole('treeitem', { name: /^gps stream$/ }),
    ).toHaveAttribute('aria-expanded', 'false');

    await tree
      .getByRole('treeitem', { name: /^gps stream$/ })
      .getByRole('button', { name: 'Expand gps' })
      .click();
    await expect(
      tree.getByRole('treeitem', { name: /^pos$/ }),
    ).toBeVisible();

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('the tree is one tab stop: arrows, Home/End, Enter toggle', async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const tree = await gotoTree(page);
    const vehicle = tree.getByRole('treeitem', { name: /^vehicle$/ });
    await vehicle.getByRole('button', { name: 'Expand vehicle' }).click();
    // Skeleton order is the store's label order: vehicle.gps precedes
    // vehicle.imu, so gps is the first boundary under the group.
    const gps = tree.getByRole('treeitem', { name: /^gps stream$/ });
    await gps.waitFor();

    // Clicking a row focuses it (the roving tabindex's active node).
    await tree.getByRole('treeitem', { name: run.name }).click();
    expect(await rowText(page)).toContain(run.name);

    // ArrowDown walks the visible rows.
    await page.keyboard.press('ArrowDown');
    expect(await rowText(page)).toBe('vehicle');
    await page.keyboard.press('ArrowDown');
    expect(await rowText(page)).toBe('gps stream');

    // ArrowRight expands the collapsed boundary (focus stays); a second
    // press moves into the first child. The awaited child-row wait is
    // load-bearing: the boundary's channels lazy-load on expansion, and
    // "move on" walks the FOCUSABLE list — pressing before the fetch
    // lands would find no children (and for the last boundary, no row
    // after it either) and no-op.
    await page.keyboard.press('ArrowRight');
    await expect(gps).toHaveAttribute('aria-expanded', 'true');
    await tree.getByRole('treeitem', { name: /^pos$/ }).waitFor();
    await page.keyboard.press('ArrowRight');
    expect(await rowText(page)).toBe('pos');
    await page.keyboard.press('ArrowDown');

    // …and the next boundary follows gps's subtree.
    expect(await rowText(page)).toBe('imu stream');
    const imu = tree.getByRole('treeitem', { name: /^imu stream$/ });
    await page.keyboard.press('ArrowRight');
    await expect(imu).toHaveAttribute('aria-expanded', 'true');
    await tree.getByRole('treeitem', { name: /^accel$/ }).waitFor();
    await page.keyboard.press('ArrowRight');
    expect(await rowText(page)).toBe('accel');
    await page.keyboard.press('ArrowDown');
    expect(await rowText(page)).toBe('gyro (deg/s)');

    // ArrowLeft on a channel moves to the parent; on an expanded boundary
    // it collapses.
    await page.keyboard.press('ArrowLeft');
    expect(await rowText(page)).toBe('imu stream');
    await page.keyboard.press('ArrowLeft');
    await expect(imu).toHaveAttribute('aria-expanded', 'false');

    // Home/End jump to the first/last visible row.
    await page.keyboard.press('End');
    expect(await rowText(page)).toBe('imu stream');
    await page.keyboard.press('Home');
    expect(await rowText(page)).toContain(run.name);

    // Enter toggles a boundary's expansion.
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(imu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Enter');
    await expect(imu).toHaveAttribute('aria-expanded', 'false');

    // One tab stop: Tab leaves the tree entirely.
    await page.keyboard.press('Tab');
    const escaped = await page.evaluate(
      () =>
        (document.activeElement as HTMLElement | null)?.closest(
          '[role="tree"]',
        ) === null,
    );
    expect(escaped).toBe(true);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test("filtering reveals a matched boundary's whole subtree; clearing restores", async ({
    page,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const tree = await gotoTree(page);
    // Load imu's channels into the trie FIRST: the filter forces the
    // subtree of what is loaded — it never fetches on its own (lazy load
    // stays lazy under a filter).
    const vehicle = tree.getByRole('treeitem', { name: /^vehicle$/ });
    await vehicle.getByRole('button', { name: 'Expand vehicle' }).click();
    const imu = tree.getByRole('treeitem', { name: /^imu stream$/ });
    await imu.getByRole('button', { name: 'Expand imu' }).click();
    await expect(
      tree.getByRole('treeitem', { name: /^accel$/ }),
    ).toBeVisible();

    const filter = page.getByLabel('Filter runs and channels');
    await filter.fill('imu');
    // The matched boundary shows its whole loaded subtree, expanded…
    await expect(imu).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^accel$/ }),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^gyro \(deg\/s\)$/ }),
    ).toBeVisible();
    // …its ancestor path stays for context…
    await expect(vehicle).toBeVisible();
    // …and the non-matching branch drops out entirely.
    await expect(
      tree.getByRole('treeitem', { name: /^gps stream$/ }),
    ).toHaveCount(0);

    // A channel-name filter matches within the loaded subtree; the
    // unmatched sibling channel drops out.
    await filter.fill('accel');
    await expect(
      tree.getByRole('treeitem', { name: /^accel$/ }),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^gyro \(deg\/s\)$/ }),
    ).toHaveCount(0);
    await expect(imu).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^gps stream$/ }),
    ).toHaveCount(0);

    // Clearing restores the user's expansion state: imu stays expanded
    // (the test opened it), gps was never opened — its channel stays
    // lazy beneath it.
    await filter.fill('');
    await expect(
      tree.getByRole('treeitem', { name: /^gps stream$/ }),
    ).toBeVisible();
    await expect(imu).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^accel$/ }),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /^pos$/ }),
    ).toHaveCount(0);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('the deep tree passes axe WCAG 2.x AA', async ({ page }) => {
    const tree = await gotoTree(page);
    await expectNoViolations(page, 'tree: run expanded to groups');

    const vehicle = tree.getByRole('treeitem', { name: /^vehicle$/ });
    await vehicle.getByRole('button', { name: 'Expand vehicle' }).click();
    await expectNoViolations(page, 'tree: boundaries visible');

    const imu = tree.getByRole('treeitem', { name: /^imu stream$/ });
    await imu.getByRole('button', { name: 'Expand imu' }).click();
    await expectNoViolations(page, 'tree: channel leaves at depth 4');

    // Selecting and plotting a leaf (the row stack's new row + the
    // inspector's channel sheet at depth). The tree's plotted indicator
    // and per-row + button are gone with the chips — the row IS the
    // plotted surface, and Enter on the focused row is the keyboard add
    // path (the click above already focused it).
    const accel = tree.getByRole('treeitem', { name: /^accel$/ });
    await accel.click();
    await expectNoViolations(page, 'tree: channel selected');
    await page.keyboard.press('Enter');
    await expect(
      rowWithLegend(page.getByRole('region', { name: 'Plot' }), 'accel'),
    ).toHaveCount(1);
    await expectNoViolations(page, 'tree: channel plotted');
  });
});
