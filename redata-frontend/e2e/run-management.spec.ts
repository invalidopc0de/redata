import { test, expect } from '@playwright/test';
import {
  createRun,
  deleteRunById,
  gql,
  localDayString,
  uniqueName,
  watchConsoleErrors,
} from './helpers';

// Covers the run-lifecycle stories of docs/user-stories.md (US-runs.browse
// through US-runs.modify): one run travels the whole journey — created,
// inspected, property-mutated, renamed, and deleted — driven exclusively
// through accessible queries (role/label/name), so the test doubles as a
// keyboard/AT sanity check.

test('run lifecycle: create → inspect → properties → rename → delete', async ({
  page,
}) => {
  const consoleErrors = watchConsoleErrors(page);
  const runName = uniqueName('e2e lifecycle');

  // --- US-runs.create: create a run from Home ---------------------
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

  // --- US-runs.browse: the new run appears in the list --------------
  const runLink = page.getByRole('link', { name: runName });
  await expect(runLink).toBeVisible();

  // --- US-runs.inspect: open the run detail via its link -----------
  await runLink.click();
  await expect(page).toHaveURL(/\/run\/[0-9a-f-]{36}/);
  await expect(
    page.getByRole('heading', { name: runName, level: 1 }),
  ).toBeVisible();
  await expect(page.getByText('No system')).toBeVisible();
  await expect(page.getByText('No properties yet.')).toBeVisible();

  // --- US-props.manage: property upsert — same name twice stays one row ---
  // The always-on "Set a property" card is the "Add property" dialog now
  // (demo pass, D12): each set opens it, fills Name + Value, and saves.
  const addProperty = async (name: string, value: string) => {
    await page.getByRole('button', { name: 'Add property' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add property' });
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Value').fill(value);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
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
    page.getByRole('heading', { name: renamed, level: 1 }),
  ).toBeVisible();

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

  // Deletion returns to Home and the run is gone.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: renamed })).toHaveCount(0);

  expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toEqual(
    [],
  );
});

test('search filters runs by name', async ({ page }) => {
  const consoleErrors = watchConsoleErrors(page);
  const runName = uniqueName('e2e search');
  const runId = await createRun(page.request, runName);
  try {
    // Old deep links keep working and seed the filter (US-runs.search AC).
    await page.goto(`/search?q=${encodeURIComponent(runName)}`);
    await expect(page).toHaveURL(/\/\?q=/);
    await expect(
      page.getByRole('searchbox', { name: 'Filter runs by name' }),
    ).toHaveValue(runName);
    await expect(page.getByRole('link', { name: runName })).toBeVisible();

    // The filter box lives on the Runs page now — the standalone /search
    // page was merged into it.
    await page.goto('/');

    const filter = page.getByRole('searchbox', { name: 'Filter runs by name' });
    await expect(filter).toBeVisible();

    await filter.fill(runName);
    await expect(page.getByRole('link', { name: runName })).toBeVisible();
    await expect(page.getByText(/1 of \d+ runs matching/)).toBeVisible();

    // Case-insensitive substring matching.
    await filter.fill(runName.toUpperCase().split(' ')[0]);
    await expect(page.getByRole('link', { name: runName })).toBeVisible();

    // No matches → empty state.
    await filter.fill('zzz-no-such-run-zzz');
    await expect(page.getByText('No matching runs')).toBeVisible();
    await expect(page.getByRole('link', { name: runName })).toHaveCount(0);
  } finally {
    await deleteRunById(page.request, runId);
  }
  expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toEqual(
    [],
  );
});

test('system and created-date filters narrow the runs list', async ({
  page,
}) => {
  const consoleErrors = watchConsoleErrors(page);
  const runName = uniqueName('e2e filters');

  // The schema has no deleteSystem — reuse one stable e2e system so
  // repeated runs don't accumulate dropdown entries.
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
  // Date assertions anchor on the run's actual created day, not "today",
  // so a midnight crossing mid-test can't flip an inclusive bound.
  const { run: createdRun } = await gql<{ run: { createdAt: string } }>(
    page.request,
    'query($id: ID!) { run(id: $id) { createdAt } }',
    { id: runId },
  );
  const created = new Date(createdRun.createdAt);
  const createdDay = localDayString(created);
  const dayAfter = localDayString(
    new Date(created.getFullYear(), created.getMonth(), created.getDate() + 1),
  );
  try {
    await page.goto('/');
    const bar = page.getByRole('group', { name: 'Run filters' });

    // System filter: only that system's runs remain, and the count line
    // names the active filter.
    await bar.getByRole('combobox', { name: /System/ }).click();
    await page.getByRole('option', { name: 'e2e-systems' }).click();
    await expect(page.getByRole('link', { name: runName })).toBeVisible();
    await expect(page.getByText(/· system: e2e-systems/)).toBeVisible();

    // Date bounds are inclusive local days: a future "from" excludes the
    // run created moments ago; today's date includes it again.
    await bar.getByLabel('Created from').fill(dayAfter);
    await expect(page.getByText('No matching runs')).toBeVisible();
    await bar.getByLabel('Created from').fill(createdDay);
    await expect(page.getByRole('link', { name: runName })).toBeVisible();

    // Clear drops every filter at once.
    await bar.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByRole('link', { name: runName })).toBeVisible();
    await expect(page.getByText(/system: e2e-systems/)).toHaveCount(0);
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
  await expect(page.getByText('Run not found')).toBeVisible();

  // The not-found state is not a dead end.
  await page.getByRole('button', { name: 'All runs' }).click();
  await expect(
    page.getByRole('heading', { name: 'Runs', level: 1 }),
  ).toBeVisible();

  expect(consoleErrors, `console errors: ${consoleErrors.join('; ')}`).toEqual(
    [],
  );
});
