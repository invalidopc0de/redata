import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  gql,
  rowWithLegend,
  scopeRuns,
  watchConsoleErrors,
} from './helpers';

// The channel-types slice (proposal Option 2): the catalog records the
// Iceberg/Trino type each channel was registered with, the inspector
// shows it, and non-float channels — the boolean digital states and the
// int64 enum/clock of the demo's state word — ingest and plot on the
// unchanged float64 wire.
//
// The journey runs against the loaded demo run: scripts/
// rocket_telemetry_demo.py's veh.state state word carries the boolean
// and bigint channels. Discovery is by channel TYPE, not a fixed run
// name — demo runs accumulate versioned names across rounds
// (pf07-flight, -v2, …), and only runs loaded since the slice records
// types. On a stack without the demo loaded the test skips (the suite
// stays green from bare fixtures).

type DemoRun = { id: string; name: string };
type DemoChannel = { id: string; name: string; valueType: string | null };

/**
 * The newest pf07 run carrying both a boolean and a bigint channel
 * (the demo's recorded-type runs), preferring the state word's named
 * channels.
 */
async function findDemoChannels(
  request: APIRequestContext,
): Promise<{
  run: DemoRun;
  boolChannel: DemoChannel;
  intChannel: DemoChannel;
} | null> {
  const runs = await gql<{ runs: DemoRun[] }>(
    request,
    'query { runs(name: "pf07", limit: 40) { id name } }',
  );
  for (const run of runs.runs) {
    const data = await gql<{ runChannels: DemoChannel[] }>(
      request,
      'query($runId: ID!) { runChannels(runId: $runId) { id name valueType } }',
      { runId: run.id },
    );
    const pick = (names: string[], type: string): DemoChannel | undefined =>
      names
        .map(
          (n) =>
            data.runChannels.find((c) => c.name === n && c.valueType === type),
        )
        .find((c): c is DemoChannel => c !== undefined) ??
      data.runChannels.find((c) => c.valueType === type);
    const boolChannel = pick(['valve_open'], 'boolean');
    const intChannel = pick(['mode', 'clock_ns'], 'bigint');
    if (boolChannel && intChannel) return { run, boolChannel, intChannel };
  }
  return null;
}

/**
 * The newest pf07 run whose "mode" channel declares an enum label map
 * (the round-2 follow-up's typed run — the demo's later runs carry the
 * map as per-channel metadata; the earlier ones only as the run's
 * enum_map property, which the follow-up dropped).
 */
async function findEnumDemoRun(
  request: APIRequestContext,
): Promise<{ run: DemoRun } | null> {
  const runs = await gql<{ runs: DemoRun[] }>(
    request,
    'query { runs(name: "pf07", limit: 40) { id name } }',
  );
  for (const run of runs.runs) {
    const data = await gql<{
      runChannels: { id: string; name: string; metadata: string }[];
    }>(
      request,
      'query($runId: ID!) { runChannels(runId: $runId) { id name metadata } }',
      { runId: run.id },
    );
    const declaresEnum = (metadata: string): boolean => {
      try {
        return Boolean(
          (JSON.parse(metadata) as { enum_map?: Record<string, string> })
            .enum_map?.['0'],
        );
      } catch {
        return false;
      }
    };
    if (
      data.runChannels.some((c) => c.name === 'mode' && declaresEnum(c.metadata))
    ) {
      return { run };
    }
  }
  return null;
}

/** /explore with the demo run scoped and its veh.state stream expanded. */
async function gotoDemoStream(page: Page, runName: string) {
  await page.goto('/explore');
  const tree = page.getByRole('tree', {
    name: 'Runs and telemetry channels',
  });
  await expect(tree).toBeVisible();
  await scopeRuns(page, [runName]);
  await tree
    .getByRole('treeitem', { name: runName })
    .getByRole('button', { name: `Expand ${runName}` })
    .click();
  // The trie groups streams by leading segment: veh.state nests under
  // the "veh" group, whose child is the stream's boundary node (its
  // accessible name carries the last segment plus the sr-only " stream").
  const vehGroup = tree.getByRole('treeitem', { name: /^veh$/ });
  await expect(vehGroup).toBeVisible();
  await vehGroup.getByRole('button', { name: 'Expand veh' }).click();
  const stateStream = tree.getByRole('treeitem', { name: /^state stream$/ });
  await expect(stateStream).toBeVisible();
  await stateStream.getByRole('button', { name: 'Expand state' }).click();
  return tree;
}

test.describe('channel types', () => {
  test('demo channels plot and the inspector shows their recorded types', async ({
    page,
    request,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const demo = await findDemoChannels(request);
    test.skip(
      !demo,
      'no demo run with recorded types loaded — run scripts/rocket_telemetry_demo.py',
    );
    if (!demo) return; // narrowing only; test.skip aborted above

    const tree = await gotoDemoStream(page, demo.run.name);
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    const plot = page.getByRole('region', { name: 'Plot' });
    const status = page.getByRole('status');

    // The boolean channel: the inspector shows the recorded type, and
    // adding it plots on the float64 wire (0/1 through the cast — the
    // duty cycle the demo's verify section proves server-side).
    const valveItem = tree.getByRole('treeitem', { name: /^valve_open$/ });
    await expect(valveItem).toBeVisible();
    await valveItem.click();
    await expect(
      inspector.getByRole('heading', { name: 'valve_open' }),
    ).toBeVisible();
    await expect(inspector.getByText('boolean', { exact: true })).toBeVisible();
    await inspector.getByRole('button', { name: 'Add to plot' }).click();
    await expect(status).toContainText('Added valve_open to plot');
    const valveRow = rowWithLegend(plot, 'valve_open');
    await expect(valveRow).toHaveCount(1);
    await expect(valveRow.locator('canvas')).toBeVisible();

    // The int64 enum channel: same journey, its recorded type.
    const modeItem = tree.getByRole('treeitem', { name: /^mode$/ });
    await expect(modeItem).toBeVisible();
    await modeItem.click();
    await expect(inspector.getByRole('heading', { name: 'mode' })).toBeVisible();
    await expect(inspector.getByText('bigint', { exact: true })).toBeVisible();
    await inspector.getByRole('button', { name: 'Add to plot' }).click();
    await expect(status).toContainText('Added mode to plot');

    // Both channels ride the stack as their own rows (a channel lives in
    // exactly one row), each with its chart mounted.
    await expect(rowWithLegend(plot, 'mode')).toHaveCount(1);
    await expect(rowWithLegend(plot, 'valve_open')).toHaveCount(1);
    await expect(plot.locator('[data-row-id] canvas')).toHaveCount(2);

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });

  test('the inspector shows the mode channel’s enum label map', async ({
    page,
    request,
  }) => {
    const consoleErrors = watchConsoleErrors(page);
    const demo = await findEnumDemoRun(request);
    test.skip(
      !demo,
      'no demo run with per-channel enum metadata loaded — re-run scripts/rocket_telemetry_demo.py',
    );
    if (!demo) return; // narrowing only; test.skip aborted above

    const tree = await gotoDemoStream(page, demo.run.name);
    const inspector = page.getByRole('complementary', { name: 'Inspector' });

    const modeItem = tree.getByRole('treeitem', { name: /^mode$/ });
    await expect(modeItem).toBeVisible();
    await modeItem.click();
    await expect(
      inspector.getByRole('heading', { name: 'mode' }),
    ).toBeVisible();
    // The labels the channel declares — the map that rode the run's
    // properties until the round-2 follow-up moved it onto the channel.
    await expect(
      inspector.getByText('Enum map', { exact: true }),
    ).toBeVisible();
    const enumRow = inspector.locator('dd', { hasText: 'PAD_HOLD' });
    await expect(enumRow).toContainText('0=PAD_HOLD');
    await expect(enumRow).toContainText('7=LANDED');

    expect(
      consoleErrors,
      `console errors: ${consoleErrors.join(' | ')}`,
    ).toEqual([]);
  });
});
