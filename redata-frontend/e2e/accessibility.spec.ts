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
  await expectNoViolations(page, 'home');
});

test('search passes axe WCAG 2.x AA', async ({ page }) => {
  await page.goto('/search');
  await page.getByRole('searchbox').waitFor();
  await expectNoViolations(page, 'search');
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
