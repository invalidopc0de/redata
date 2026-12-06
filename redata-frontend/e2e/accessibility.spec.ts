import { test } from '@playwright/test';
import {
  createRun,
  deleteRunById,
  expectNoViolations,
  uniqueName,
} from './helpers';

// Automated accessibility audits (WCAG 2.2 AA target from the stories'
// context). shadcn/Radix ships most semantics; these scans catch regressions
// in our composition (labels, contrast, regions, dialog roles). The
// /explore + Telemetry scans live in timeseries.spec.ts (they need ingested
// data); expectNoViolations is shared via helpers.

test('home passes axe WCAG 2.x AA', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { name: 'Runs', level: 1 }).waitFor();
  // The run-name filter lives on this page now (the standalone /search
  // page was merged into it), so this scan covers it too.
  await page.getByRole('searchbox', { name: 'Filter runs by name' }).waitFor();
  await expectNoViolations(page, 'home');
});

test('run info and the delete dialog pass axe WCAG 2.x AA', async ({
  page,
}) => {
  const runName = uniqueName('e2e a11y');
  const runId = await createRun(page.request, runName);
  try {
    await page.goto(`/run/${runId}`);
    await page.getByRole('heading', { name: runName, level: 1 }).waitFor();
    await expectNoViolations(page, 'run info');

    // The destructive confirmation dialog is audited in its open state.
    await page.getByRole('button', { name: 'Delete run' }).click();
    await page.getByRole('alertdialog').waitFor();
    await expectNoViolations(page, 'delete dialog');
  } finally {
    await deleteRunById(page.request, runId);
  }
});
