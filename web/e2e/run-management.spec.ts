import { test, expect } from '@playwright/test';
import {
  createRun,
  deleteRunById,
  gql,
  uniqueName,
  watchConsoleErrors,
} from './helpers';

// Covers the run-lifecycle stories of docs/user-stories.md (US-runs.create
// through US-runs.modify) on the RUN BROWSER surface: one run travels the
// whole journey — created, inspected in the detail pane, property-mutated,
// renamed, and deleted — driven exclusively through accessible queries
// (role/label/name), so the test doubles as a keyboard/AT sanity check.
//
// The browser (run-browser slice) replaced the flat runs list + the
// standalone details page: a system-less run surfaces in the tree's Recent
// smart list, selection opens the detail pane (RunInfo's content lifted
// whole), and the URL carries the selection. The US-runb.* stories describe
// this surface; the old US-runs.browse/inspect flows are superseded.

test('run lifecycle: create → inspect → properties → rename → delete', async ({
  page,
}) => {
  const consoleErrors = watchConsoleErrors(page);
  const runName = uniqueName('e2e lifecycle');

  // --- US-runs.create: create a run from the browser -----------------
  await page.goto('/');
  await page.getByRole('button', { name: 'New Run' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New Run' });
  await expect(dialog).toBeVisible();

  // Submitting an empty name is blocked by native validation, which focuses
  // the first invalid field; the dialog stays open and the draft is kept.
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Name')).toBeFocused();

  await dialog.getByLabel('Name').fill(runName);
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();

  // --- inspect: a system-less run lands in the Recent smart list ------
  await page.getByRole('button', { name: 'Expand Recent runs' }).click();
  const runItem = page.getByRole('treeitem', { name: runName });
  await expect(runItem).toBeVisible();
  await runItem.click();

  // The detail pane fills (RunInfo's content lifted whole).
  await expect(
    page.getByRole('heading', { name: runName, level: 2 }),
  ).toBeVisible();
  await expect(page.getByText('No system')).toBeVisible();
  await expect(page.getByText('No properties yet.')).toBeVisible();

  // --- US-props.manage: property upsert — same name twice stays one row ---
  const addProperty = async (name: string, value: string) => {
    await page.getByRole('button', { name: 'Add property' }).click();
    const propDialog = page.getByRole('dialog', { name: 'Add property' });
    await propDialog.getByLabel('Name').fill(name);
    await propDialog.getByLabel('Value').fill(value);
    await propDialog.getByRole('button', { name: 'Save' }).click();
    await expect(propDialog).toBeHidden();
  };
  await addProperty('thrust', '10k');
  const thrustRow = page.getByRole('row').filter({ hasText: 'thrust' });
  await expect(thrustRow).toHaveCount(1);
  await expect(thrustRow).toContainText('10k');
  await expect(page.getByText('No properties yet.')).toHaveCount(0);

  // Upsert: the same name again updates in place — one row.
  await addProperty('thrust', '12k lbf');
  await expect(thrustRow).toHaveCount(1);
  await expect(thrustRow).toContainText('12k lbf');

  // --- US-props.manage: edit a property value through its dialog ----
  await page.getByRole('button', { name: 'Edit property thrust' }).click();
  const editDialog = page.getByRole('dialog', {
    name: 'Edit property: thrust',
  });
  await expect(editDialog).toBeVisible();
  await editDialog.getByLabel('Value').fill('13k lbf');
  await editDialog.getByRole('button', { name: 'Save' }).click();
  await expect(editDialog).toBeHidden();
  await expect(thrustRow).toContainText('13k lbf');

  // --- US-props.manage: delete a property ---------------------------
  await page.getByRole('button', { name: 'Delete property thrust' }).click();
  await expect(thrustRow).toHaveCount(0);
  await expect(page.getByText('No properties yet.')).toBeVisible();

  // --- US-runs.modify: rename ---------------------------------------
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  const renameDialog = page.getByRole('dialog', { name: 'Rename run' });
  await expect(renameDialog).toBeVisible();
  await expect(renameDialog.getByLabel('Name')).toHaveValue(runName);
  const renamed = `${runName} (rerun)`;
  await renameDialog.getByLabel('Name').fill(renamed);
  await renameDialog.getByRole('button', { name: 'Save' }).click();
  await expect(renameDialog).toBeHidden();
  await expect(
    page.getByRole('heading', { name: renamed, level: 2 }),
  ).toBeVisible();

  // The rename must reach the TREE too, not just the detail pane (CR-1/CR-2:
  // the lifecycle used to pass vacuously because nothing invalidated the
  // tree). Exact matching — runName is a prefix of renamed, so a substring
  // match would still see the old name inside the new one.
  await expect(
    page.getByRole('treeitem', { name: renamed, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('treeitem', { name: runName, exact: true }),
  ).toHaveCount(0);

  // --- US-runs.modify: delete behind a confirmation -------------------
  // Focus must start on the safe action (Cancel), per the design stories.
  await page.getByRole('button', { name: 'Delete run' }).click();
  const deleteDialog = page.getByRole('alertdialog', { name: 'Delete run' });
  await expect(deleteDialog).toBeVisible();
  await expect(
    deleteDialog.getByRole('button', { name: 'Cancel' }),
  ).toBeFocused();
  await deleteDialog
    .getByRole('button', { name: 'Delete', exact: true })
    .click();

  // Deletion clears the selection and the run is gone from the tree. The
  // count-0 is meaningful because the rename above just proved the renamed
  // treeitem was visible (it is not vacuous).
  await expect(
    page.getByRole('treeitem', { name: renamed, exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText('Select a run to inspect it.'),
  ).toBeVisible();

  expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toEqual(
    [],
  );
});

test('search narrows the browser live', async ({ page }) => {
  const consoleErrors = watchConsoleErrors(page);
  const runName = uniqueName('e2e search');
  const runId = await createRun(page.request, runName);
  try {
    // Old deep links keep working and seed the search (US-runs.search AC).
    await page.goto(`/search?q=${encodeURIComponent(runName)}`);
    await expect(page).toHaveURL(/\/\?q=/);
    await expect(
      page.getByRole('searchbox', {
        name: 'Search runs, systems, and properties',
      }),
    ).toHaveValue(runName);

    // A system-less match surfaces in Recent; expand it.
    await page.getByRole('button', { name: 'Expand Recent runs' }).click();
    await expect(page.getByRole('treeitem', { name: runName })).toBeVisible();

    // The search box lives on the browser now — the standalone /search page
    // was merged into it. Typing narrows live.
    await page.goto('/');
    const filter = page.getByRole('searchbox', {
      name: 'Search runs, systems, and properties',
    });
    await expect(filter).toBeVisible();
    await filter.fill(runName);
    await page.getByRole('button', { name: 'Expand Recent runs' }).click();
    await expect(page.getByRole('treeitem', { name: runName })).toBeVisible();

    // No matches → the empty state offers Clear filters.
    await filter.fill('zzz-no-such-run-zzz');
    await expect(page.getByText('No matching runs.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByText('No matching runs.')).toHaveCount(0);
  } finally {
    await deleteRunById(page.request, runId);
  }
  expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toEqual(
    [],
  );
});

test('system drill-in and date quick-ranges narrow the browser', async ({
  page,
}) => {
  const consoleErrors = watchConsoleErrors(page);
  const runName = uniqueName('e2e filters');

  // The schema has no deleteSystem — reuse one stable e2e system so
  // repeated runs don't accumulate tree entries.
  const existing = await gql<{ systems: { id: string; name: string }[] }>(
    page.request,
    '{ systems { id name } }',
  );
  const systemId =
    existing.systems.find((s) => s.name === 'e2e-systems')?.id ??
    (
      await gql<{ createSystem: { id: string } }>(
        page.request,
        'mutation($input: NewSystem!) { createSystem(input: $input) { id } }',
        { input: { name: 'e2e-systems' } },
      )
    ).createSystem.id;

  const runId = await createRun(page.request, runName, systemId);
  try {
    await page.goto('/');

    // System drill-in (D4's system param): clicking the system scopes the
    // browser to it, and the active-filter bar names the scope.
    await page.getByRole('treeitem', { name: /e2e-systems/ }).click();
    await expect(page).toHaveURL(/system=/);
    await expect(
      page.getByRole('group', { name: 'Active filters' }),
    ).toContainText('system: e2e-systems');
    // The system's run is reachable in the scoped tree.
    await expect(page.getByRole('treeitem', { name: runName })).toBeVisible();

    // Date quick-ranges are relative windows (all/7d/30d): a run created
    // moments ago stays visible under every window.
    await page.getByRole('button', { name: '7d' }).click();
    await expect(page).toHaveURL(/range=7d/);
    await expect(page.getByRole('treeitem', { name: runName })).toBeVisible();

    // Clear drops every filter at once.
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page).not.toHaveURL(/system=/);
    await expect(page).not.toHaveURL(/range=/);
    await expect(
      page.getByRole('group', { name: 'Active filters' }),
    ).toHaveCount(0);
  } finally {
    await deleteRunById(page.request, runId);
  }
  expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toEqual(
    [],
  );
});

test('unknown run id shows the not-found state', async ({ page }) => {
  const consoleErrors = watchConsoleErrors(page);
  await page.goto('/run/00000000-0000-0000-0000-000000000000');
  // The deep link re-points at the browser with that run selected; an
  // unknown id is a loud not-found in the detail pane, not a blank page.
  await expect(page).toHaveURL(/\?run=/);
  await expect(page.getByText('Run not found')).toBeVisible();

  // The not-found state is not a dead end: the discovery tree stays usable.
  await expect(
    page.getByRole('tree', { name: 'Systems and runs' }),
  ).toBeVisible();

  expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toEqual(
    [],
  );
});
