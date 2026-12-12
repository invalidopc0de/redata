import { test, expect, type Page } from '@playwright/test';
import {
  expectNoViolations,
  gql,
  uniqueName,
  watchConsoleErrors,
} from './helpers';

// The run-browser journeys (docs/user-stories.md "Stories — run browser"):
// US-runb.find, US-runb.tree, US-runb.inspect, US-runb.saved-views, plus the
// URL/deep-link contract (REQ-runb.deeplink) and the failure states. The
// group tree ships EMPTY (D5: the real topology is deploy data, and v1 has
// no group mutation), so these journeys drive the reachable surface —
// ungrouped systems, their runs, saved views, and the detail pane.
// Server-side subtree rollups are covered by the Go integration tests and
// the client-side assembly by treeModel's unit tests.

interface Seed {
  runId: string;
  systemId?: string;
}

/** Seed a system (reusing a stable name) and a run carrying properties. */
async function seedRun(
  page: Page,
  name: string,
  props: Record<string, string>,
  systemName?: string,
): Promise<Seed> {
  let systemId: string | undefined;
  if (systemName) {
    const existing = await gql<{ systems: { id: string; name: string }[] }>(
      page.request,
      '{ systems { id name } }',
    );
    systemId =
      existing.systems.find((s) => s.name === systemName)?.id ??
      (
        await gql<{ createSystem: { id: string } }>(
          page.request,
          'mutation($input: NewSystem!) { createSystem(input: $input) { id } }',
          { input: { name: systemName } },
        )
      ).createSystem.id;
  }
  const created = await gql<{ createRun: { id: string } }>(
    page.request,
    'mutation($input: NewRun!) { createRun(input: $input) { id } }',
    { input: { name, systemId } },
  );
  const runId = created.createRun.id;
  for (const [key, value] of Object.entries(props)) {
    await gql(
      page.request,
      'mutation($input: NewRunProperty!) { setRunProperty(input: $input) { id } }',
      { input: { runId, name: key, value } },
    );
  }
  return { runId, systemId };
}

async function cleanup(page: Page, seeds: Seed[]) {
  for (const seed of seeds) {
    await gql(page.request, 'mutation($id: ID!) { deleteRun(id: $id) }', {
      id: seed.runId,
    });
  }
}

const SEARCH = 'Search runs, systems, and properties';

/** Resolves when a putState write lands server-side. The pane's state
 * writes are optimistic — the UI moves before the server does — so a
 * journey that reloads after one (the reload re-reads the state bundle)
 * waits for the write first. Call BEFORE the action that triggers it:
 * a response that already arrived would never match. */
function stateWriteLanded(page: Page) {
  return page.waitForResponse(
    (res) =>
      res.url().includes('/query') &&
      (res.request().postData() ?? '').includes('putState'),
  );
}

type StateShape = {
  favorites: string[];
  views: { name: string; params: string }[];
  hiddenPresets: string[];
};

const STATE_Q = '{ state { favorites views { name params } hiddenPresets } }';
const PUT_STATE_MUT = `mutation($input: StateInput!) {
  putState(input: $input) { favorites }
}`;

/** Journeys that write the state bundle (a saved view, a hidden preset)
 * restore it afterwards: the server row outlives the test context — the
 * old localStorage died with it — and v1 has no restore UI for hides. */
async function readPilotState(page: Page): Promise<StateShape> {
  const data = await gql<{ state: StateShape }>(page.request, STATE_Q);
  return data.state;
}

async function restorePilotState(
  page: Page,
  state: StateShape,
): Promise<void> {
  await gql(page.request, PUT_STATE_MUT, { input: state });
}

test.describe('US-runb.find — find a recent run fast', () => {
  test('search narrows the tree live across names, systems, and properties', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('find');
    const seeds: Seed[] = [];
    try {
      seeds.push(await seedRun(page, `${tag} alpha`, { vehicle: 'V42' }, `${tag} pad`));
      seeds.push(await seedRun(page, `${tag} beta`, { vehicle: 'V43' }, `${tag} range`));

      await page.goto('/');
      const search = page.getByRole('searchbox', { name: SEARCH });

      // By run name. The match shows under its (force-expanded) system;
      // the non-match disappears from the tree.
      await search.fill(tag + ' alpha');
      await expect(page.getByRole('treeitem', { name: `${tag} alpha` })).toBeVisible();
      await expect(page.getByRole('treeitem', { name: `${tag} beta` })).toHaveCount(0);

      // By property value (V42 matches only alpha).
      await search.fill('V42');
      await expect(page.getByRole('treeitem', { name: `${tag} alpha` })).toBeVisible();
      await expect(page.getByRole('treeitem', { name: `${tag} beta` })).toHaveCount(0);

      // By system name.
      await search.fill(tag + ' range');
      await expect(page.getByRole('treeitem', { name: `${tag} beta` })).toBeVisible();
      await expect(page.getByRole('treeitem', { name: `${tag} alpha` })).toHaveCount(0);

      // No match → the empty state offers Clear filters.
      await search.fill('zzz-nothing');
      await expect(page.getByText('No matching runs.')).toBeVisible();
      await page.getByRole('button', { name: 'Clear filters' }).click();
      await expect(page.getByText('No matching runs.')).toHaveCount(0);
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  // Search-input race (review round 1): the box is controlled off the URL
  // and setSearchParams lands a render later, so machine-speed typing used
  // to drop characters — the input snapped back to the stale q mid-string
  // (deterministic at 0ms inter-key, converging at >=30ms). The box now
  // mirrors its value locally and pulls from the URL only for an external
  // change. Pinned: a delay-0 pressSequentially lands the FULL string in
  // the box and the address, and filters the tree to it.
  test('search keeps every character at machine-typing speed', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('race');
    const seeds: Seed[] = [];
    try {
      seeds.push(
        await seedRun(page, `${tag} alpha`, { vehicle: 'V42' }, `${tag} pad`),
      );
      seeds.push(
        await seedRun(page, `${tag} beta`, { vehicle: 'V43' }, `${tag} pad`),
      );
      await page.goto('/');
      const search = page.getByRole('searchbox', { name: SEARCH });
      const query = `${tag} alpha`;

      // delay 0: every keypress in its own tick, no settle between them —
      // the speed that used to drop characters.
      await search.pressSequentially(query, { delay: 0 });

      // The box shows the full string, not a snapped-back prefix…
      await expect(search).toHaveValue(query);
      // …and the address carries the committed q (the source of truth).
      await expect
        .poll(() => new URL(page.url()).searchParams.get('q'))
        .toBe(query);
      // The tree filtered to the match — the whole query, not a lost tail.
      await expect(
        page.getByRole('treeitem', { name: `${tag} alpha` }),
      ).toBeVisible();
      await expect(
        page.getByRole('treeitem', { name: `${tag} beta` }),
      ).toHaveCount(0);
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  test('date quick-ranges scope the fetch', async ({ page }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('range');
    const seeds: Seed[] = [];
    try {
      seeds.push(await seedRun(page, `${tag} run`, {}));
      await page.goto('/');
      // A run created moments ago is inside every relative window.
      await page.getByRole('button', { name: '7d' }).click();
      await expect(page).toHaveURL(/range=7d/);
      await page.getByRole('button', { name: 'Expand Recent runs' }).click();
      await expect(page.getByRole('treeitem', { name: `${tag} run` })).toBeVisible();
      await page.getByRole('button', { name: 'All', exact: true }).click();
      await expect(page).not.toHaveURL(/range=/);
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  test('a saved view carrying property pairs shows them as removable chips', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('propview');
    const seeds: Seed[] = [];
    const before = await readPilotState(page);
    try {
      // Two runs carrying vehicle=V42. The facet wall and the detail
      // pane's Found-via block are both gone (amendments A3/A4), so the
      // property pair enters through the URL's prop param — the
      // shareable contract saved views ride on.
      seeds.push(await seedRun(page, `${tag} a`, { vehicle: 'V42' }));
      seeds.push(await seedRun(page, `${tag} b`, { vehicle: 'V42' }));

      await page.goto('/?prop=vehicle=V42');
      const bar = page.getByRole('group', { name: 'Active filters' });
      await expect(bar).toContainText('vehicle=V42');

      // Save the property selection as a view, then clear it away. The
      // save is a server write — land it before the reload below, so
      // the restore in the finally cannot be overwritten by a straggler.
      await page.getByRole('button', { name: 'Save view' }).click();
      await page.getByLabel('View name').fill(`${tag} propview`);
      const saveLanded = stateWriteLanded(page);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await saveLanded;
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect(bar).toHaveCount(0);

      // Re-applying the view brings the property pair back as a chip —
      // nothing rides in invisible state — and survives a refresh.
      await page
        .getByRole('button', { name: `${tag} propview`, exact: true })
        .click();
      await expect(bar).toContainText('vehicle=V42');
      await page.reload();
      await expect(bar).toContainText('vehicle=V42');

      // The chip removes its pair; with the last filter gone the bar
      // folds away.
      await page
        .getByRole('button', { name: 'Remove filter vehicle=V42' })
        .click();
      await expect(bar).toHaveCount(0);
    } finally {
      await cleanup(page, seeds);
      // The saved view outlives the test context; restore the bundle so
      // it does not leak into the journeys after this one.
      await restorePilotState(page, before);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });
});

test.describe('US-runb.tree — browse by system group', () => {
  test('a system expands to lazy-loaded runs grouped by day; selection syncs to the URL', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('tree');
    const seeds: Seed[] = [];
    try {
      const seed = await seedRun(page, `${tag} flight`, {}, `${tag} rack`);
      seeds.push(seed);

      await page.goto('/');
      const system = page.getByRole('treeitem', { name: `${tag} rack` });
      await expect(system).toBeVisible();
      // Collapsed: the run is not yet in the DOM (lazy per-system load).
      await expect(
        page.getByRole('treeitem', { name: `${tag} flight` }),
      ).toHaveCount(0);

      // Expand → the runs lazy-load under the system.
      await page.getByRole('button', { name: `Expand ${tag} rack` }).click();
      await expect(page.getByRole('treeitem', { name: `${tag} flight` })).toBeVisible();

      // Amendment A4's hierarchy: the tiers step — the day header sits
      // one indent group under the system, the run one under the day —
      // and the run leaf carries no caret of its own.
      const runItem = page.getByRole('treeitem', { name: `${tag} flight` });
      await expect(runItem.getByRole('button')).toHaveCount(0);
      const depths = await page.evaluate(() => {
        const tree = document.querySelector('[role="tree"]');
        if (!tree) return null;
        const groupsOf = (el: Element): number => {
          let depth = 0;
          let p = el.parentElement;
          while (p && p !== tree) {
            if (p.getAttribute('role') === 'group') depth++;
            p = p.parentElement;
          }
          return depth;
        };
        const items = [...tree.querySelectorAll('[role="treeitem"]')];
        const keyed = (el: Element) => el.hasAttribute('data-node-key');
        const system = items.find(
          (el) => keyed(el) && /rack/.test(el.textContent || ''),
        );
        const day = items.find(
          (el) =>
            !keyed(el) &&
            /^(Today|Yesterday|\d{4}-\d{2}-\d{2})/.test(
              (el.textContent || '').trim(),
            ),
        );
        const run = items.find((el) =>
          (el.getAttribute('data-node-key') || '').startsWith('run:'),
        );
        if (!system || !day || !run) return null;
        return {
          system: groupsOf(system),
          day: groupsOf(day),
          run: groupsOf(run),
        };
      });
      expect(depths).not.toBeNull();
      expect(depths!.day).toBe(depths!.system + 1);
      expect(depths!.run).toBe(depths!.day + 1);

      // Select → the detail pane fills and the URL carries the run.
      await page.getByRole('treeitem', { name: `${tag} flight` }).click();
      await expect(page).toHaveURL(new RegExp(`run=${seed.runId}`));
      await expect(
        page.getByRole('heading', { name: `${tag} flight`, level: 2 }),
      ).toBeVisible();
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  test('the recent-runs smart list selects like a tree run', async ({ page }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('recent');
    const seeds: Seed[] = [];
    try {
      const seed = await seedRun(page, `${tag} newest`, {});
      seeds.push(seed);
      await page.goto('/');
      await page.getByRole('button', { name: 'Expand Recent runs' }).click();
      await page.getByRole('treeitem', { name: `${tag} newest` }).click();
      await expect(page).toHaveURL(new RegExp(`run=${seed.runId}`));
      await expect(
        page.getByRole('heading', { name: `${tag} newest`, level: 2 }),
      ).toBeVisible();
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });
});

test.describe('US-runb.inspect — inspect a run in place', () => {
  test('the detail pane carries the run and the Explore jump', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('inspect');
    const seeds: Seed[] = [];
    try {
      const a = await seedRun(page, `${tag} a`, {});
      seeds.push(a);

      await page.goto(`/run/${a.runId}`);
      await expect(
        page.getByRole('heading', { name: `${tag} a`, level: 2 }),
      ).toBeVisible();
      // The Explore jump rides with the run.
      await expect(
        page.getByRole('link', { name: /Explore channels/ }),
      ).toHaveAttribute('href', `/explore?run=${a.runId}`);
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  test('no selection invites one', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Select a run to inspect it.')).toBeVisible();
  });
});

test.describe('US-runb.saved-views + the URL contract', () => {
  test('a saved view applies, clears, round trips, and deletes', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('views');
    const seeds: Seed[] = [];
    try {
      seeds.push(await seedRun(page, `${tag} hitl`, { program: 'HITL' }));
      await page.goto('/');

      // Presets render alongside user-saved ones. (exact: the preset's
      // hide button's name contains the preset's.)
      await expect(
        page.getByRole('button', { name: 'HITL — this month', exact: true }),
      ).toBeVisible();

      // Set a filter, save it under a name. The save is a server write
      // (the state bundle); the reload below re-reads it.
      await page.getByRole('searchbox', { name: SEARCH }).fill('HITL');
      await page.getByRole('button', { name: 'Save view' }).click();
      await page.getByLabel('View name').fill(`${tag} view`);
      const saveLanded = stateWriteLanded(page);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await saveLanded;
      const chip = page.getByRole('button', { name: `${tag} view`, exact: true });
      await expect(chip).toBeVisible();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');

      // Clear the filter, then re-apply via the chip.
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect(page.getByRole('searchbox', { name: SEARCH })).toHaveValue('');
      await chip.click();
      await expect(page.getByRole('searchbox', { name: SEARCH })).toHaveValue('HITL');

      // The URL is the source of truth: a round trip reconstructs it.
      await page.reload();
      await expect(page.getByRole('searchbox', { name: SEARCH })).toHaveValue('HITL');
      await expect(chip).toHaveAttribute('aria-pressed', 'true');

      // Clicking the active chip clears it.
      await chip.click();
      await expect(
        page.getByRole('group', { name: 'Active filters' }),
      ).toHaveCount(0);

      // The × deletes the saved view, and the deletion sticks: after a
      // reload the chip is gone for good. The deletion is a server
      // write — the reload re-reads the bundle, so wait for it.
      const deleteLanded = stateWriteLanded(page);
      await page
        .getByRole('button', { name: `Delete saved view ${tag} view` })
        .click();
      await deleteLanded;
      await expect(chip).toHaveCount(0);
      await page.reload();
      await expect(chip).toHaveCount(0);
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  test('a preset chip hides, and the hide persists across reloads', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const before = await readPilotState(page);
    try {
      await page.goto('/');

      // (exact: the hide button's name contains the preset's.)
      const preset = page.getByRole('button', {
        name: 'Vehicle V42',
        exact: true,
      });
      await expect(preset).toBeVisible();

      // The × hides the preset — no confirm, and v1 has no restore UI.
      // The hide is a server write — the reload below re-reads the
      // bundle, so wait for it.
      const hideLanded = stateWriteLanded(page);
      await page
        .getByRole('button', { name: 'Hide preset Vehicle V42' })
        .click();
      await hideLanded;
      await expect(preset).toHaveCount(0);
      // The other preset is untouched.
      await expect(
        page.getByRole('button', { name: 'HITL — this month', exact: true }),
      ).toBeVisible();

      // The hide is persisted: a reload keeps it hidden.
      await page.reload();
      await expect(preset).toHaveCount(0);
    } finally {
      // The hide outlives the test context; restore the bundle so it
      // does not leak into the journeys after this one.
      await restorePilotState(page, before);
    }

    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  // UR-1-4 (review round 1 regression): applying a saved view replaced the
  // whole param set and silently dropped the selected run, while clearing
  // the same chip preserved it — two directions of one control disagreeing.
  // The run now rides through applyView.
  test('applying a view keeps the selected run', async ({ page }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('viewrun');
    const seeds: Seed[] = [];
    try {
      const seed = await seedRun(page, `${tag} run`, { program: 'HITL' });
      seeds.push(seed);
      await page.goto('/');
      // Select the run so the address carries run=.
      await page.getByRole('button', { name: 'Expand Recent runs' }).click();
      await page.getByRole('treeitem', { name: `${tag} run` }).click();
      await expect(page).toHaveURL(new RegExp(`run=${seed.runId}`));

      // Apply a preset whose filter the run does NOT match. Applying it
      // must still keep the selection — the run param rides along.
      // (exact: the preset's hide button's name contains the preset's.)
      await page
        .getByRole('button', { name: 'Vehicle V42', exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`run=${seed.runId}`));
      await expect(
        page.getByRole('heading', { name: `${tag} run`, level: 2 }),
      ).toBeVisible();
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  test('filters and selection survive a refresh and are shareable', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('url');
    const seeds: Seed[] = [];
    try {
      const seed = await seedRun(page, `${tag} run`, { vehicle: 'V42' });
      seeds.push(seed);
      await page.goto('/');
      await page.getByRole('searchbox', { name: SEARCH }).fill('V42');
      await page.getByRole('button', { name: 'Expand Recent runs' }).click();
      await page.getByRole('treeitem', { name: `${tag} run` }).click();
      const url = page.url();
      expect(url).toContain('q=V42');
      expect(url).toContain(`run=${seed.runId}`);

      // A refresh reconstructs both the filter and the selection.
      await page.reload();
      await expect(page.getByRole('searchbox', { name: SEARCH })).toHaveValue('V42');
      await expect(
        page.getByRole('heading', { name: `${tag} run`, level: 2 }),
      ).toBeVisible();
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });

  test('/run/:id deep link lands with the run selected', async ({ page }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('deep');
    const seeds: Seed[] = [];
    try {
      const seed = await seedRun(page, `${tag} deep`, {});
      seeds.push(seed);
      await page.goto(`/run/${seed.runId}`);
      await expect(page).toHaveURL(new RegExp(`\\?run=${seed.runId}`));
      await expect(
        page.getByRole('heading', { name: `${tag} deep`, level: 2 }),
      ).toBeVisible();
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });
});

test.describe('failure states', () => {
  test('an API failure shows an alert callout, not a blank page', async ({
    page,
  }) => {
    await page.route('**/query', (route) => route.abort());
    await page.goto('/');
    // The shell renders; the failed metadata fetch surfaces as an alert.
    await expect(page.getByRole('heading', { name: 'Runs', level: 1 })).toBeVisible();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(
      page.getByRole('searchbox', { name: SEARCH }),
    ).toBeVisible();
  });
});

test.describe('favorite systems', () => {
  test('starring a system puts it at the top; unstarring restores it', async ({
    page,
  }) => {
    const errors = watchConsoleErrors(page);
    const tag = uniqueName('fav');
    const seeds: Seed[] = [];
    try {
      const seed = await seedRun(page, `${tag} flight`, {}, `${tag} pad`);
      seeds.push(seed);
      await page.goto('/');
      const tree = page.getByRole('tree', { name: 'Systems and runs' });

      // No Favorites section while nothing is favorited; the system sits
      // once, under its own position.
      await expect(
        page.getByRole('treeitem', { name: 'Favorites' }),
      ).toHaveCount(0);
      const systemItem = page.getByRole('treeitem', { name: `${tag} pad` });
      await expect(systemItem).toHaveCount(1);

      // Star it: the star is a sibling button in the system row.
      await page.getByRole('button', { name: `Favorite ${tag} pad` }).click();

      // The section appears at the very top — above Recent and the groups —
      // with the system mirrored into it, and the system ALSO stays under
      // its own position (the mirror).
      await expect(
        page.getByRole('treeitem', { name: 'Favorites' }),
      ).toBeVisible();
      await expect(systemItem).toHaveCount(2);
      const order = await tree.evaluate((el) =>
        [...el.querySelectorAll('[data-node-key]')].map((n) =>
          n.getAttribute('data-node-key'),
        ),
      );
      expect(order[0]).toBe('favorites');
      const favKey = `fav-system:${seed.systemId}`;
      expect(order).toContain(favKey);
      expect(order.indexOf(favKey)).toBeLessThan(
        order.indexOf(`system:${seed.systemId}`),
      );

      // The mirror expands like the tree's copy and lazy-loads the same
      // runs under its own namespace.
      const mirror = tree.locator(`[data-node-key="${favKey}"]`);
      await mirror.getByRole('button', { name: /^Expand/ }).click();
      await expect(
        tree.locator(`[data-node-key="fav-run:${seed.runId}"]`),
      ).toBeVisible();

      // The new markup is axe-clean with the section in view.
      await expectNoViolations(page, 'run browser with favorites');

      // Unstar (either copy toggles the same system): the section goes
      // away entirely, and the system is back to its single copy. The
      // unstar is the last server write — wait for it to land, so the
      // bundle is clean before the context tears down.
      const unstarLanded = stateWriteLanded(page);
      await page
        .getByRole('button', { name: `Unfavorite ${tag} pad` })
        .first()
        .click();
      await unstarLanded;
      await expect(
        page.getByRole('treeitem', { name: 'Favorites' }),
      ).toHaveCount(0);
      await expect(systemItem).toHaveCount(1);
      await expect(
        tree.locator(`[data-node-key="fav-run:${seed.runId}"]`),
      ).toHaveCount(0);
    } finally {
      await cleanup(page, seeds);
    }
    expect(errors, `console errors: ${errors.join('; ')}`).toEqual([]);
  });
});
