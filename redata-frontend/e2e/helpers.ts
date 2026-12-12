import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

let suiteCounter = 0;

/** Unique-per-test run name so tests stay independent on a shared dev DB. */
export function uniqueName(base: string): string {
  suiteCounter += 1;
  return `${base} ${Date.now().toString(36)}-${suiteCounter}`;
}

/**
 * The shared authenticated storageState (auth design's e2e fixture): the
 * setup project (auth.setup.ts) signs in once as pilot through the real
 * IdP and writes the session cookie here; the config hands it to every
 * browser and request context the suite creates. The wall's anonymous
 * behavior is pinned by auth.spec.ts with explicit empty states instead —
 * the config-level state would otherwise ride into those too.
 */
export const AUTH_STATE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '.auth',
  'state.json',
);

/** The family realm's seeded dev users (marktronics — the one IdP every
 * family app runs) — the suite's only credentials; dev-only, never used
 * outside development. */
export const PILOT = { username: 'pilot', password: 'demo' };
export const COPILOT = { username: 'copilot', password: 'demo' };

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** axe WCAG scan — the suite's shared a11y gate. */
export async function expectNoViolations(
  page: Page,
  where: string,
): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = results.violations.map((v) => {
    const targets = v.nodes.slice(0, 5).map((n) => n.target.join(' '));
    return `${v.id} (${v.impact}): ${v.help} — ${v.nodes.length} node(s): ${targets.join(' | ')}`;
  });
  expect(
    summary,
    `a11y violations on ${where}: ${summary.join(' || ')}`,
  ).toEqual([]);
}

/** Minimal GraphQL call against the instance under test (API-level setup). */
export async function gql<T>(
  request: APIRequestContext,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const res = await request.post('/query', {
    data: { query, variables: variables ?? {} },
  });
  const body = (await res.json()) as {
    data?: T;
    errors?: { message: string }[];
  };
  if (body.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(body.errors)}`);
  }
  return body.data as T;
}

export async function createRun(
  request: APIRequestContext,
  name: string,
  systemId?: string,
): Promise<string> {
  const data = await gql<{ createRun: { id: string } }>(
    request,
    'mutation($input: NewRun!) { createRun(input: $input) { id } }',
    { input: { name, systemId } },
  );
  return data.createRun.id;
}

/** Local-calendar YYYY-MM-DD for a Date (date-input fills). */
export function localDayString(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

export async function deleteRunById(
  request: APIRequestContext,
  id: string,
): Promise<void> {
  await gql(request, 'mutation($id: ID!) { deleteRun(id: $id) }', { id });
}

/**
 * Collect console errors and page exceptions (ui-testing.md: check the
 * touched screens for console/network noise). Assert these are empty at the
 * end of each test.
 */
export function watchConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(String(err)));
  return errors;
}

// --- Shared upload + explore-scope helpers -----------------------------------
// (Extracted from timeseries.spec.ts / plot-link.spec.ts, which carried
// identical copies — the channel-tree spec made them a third consumer.)

/** The e2e fixture parquets directory. */
export const FIXTURE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
);

/** The happy-path wide fixture's bytes (telemetry-fixture.parquet). */
export const FIXTURE_BYTES = fs.readFileSync(
  path.join(FIXTURE_DIR, 'telemetry-fixture.parquet'),
);

/** Upload bytes to a run through the REST endpoint. */
export async function uploadViaApi(
  request: APIRequestContext,
  runId: string,
  name: string,
  bytes: Buffer,
): Promise<void> {
  const res = await request.post(`/api/v1/runs/${runId}/timeseries`, {
    multipart: {
      file: { name, mimeType: 'application/vnd.apache.parquet', buffer: bytes },
    },
  });
  expect(
    res.ok(),
    `upload failed: HTTP ${res.status()} ${await res.text()}`,
  ).toBeTruthy();
}

/** Poll the job list: 'waiting' / 'ingesting' / 'complete' / 'failed: <err>'. */
export async function jobState(
  request: APIRequestContext,
  runId: string,
): Promise<string> {
  const data = await gql<{
    ingestJobs: { status: string; error: string | null }[];
  }>(
    request,
    'query($runId: ID!) { ingestJobs(runId: $runId) { status error } }',
    { runId },
  );
  const jobs = data.ingestJobs;
  if (jobs.length === 0) return 'waiting';
  if (jobs.some((j) => j.status === 'RECEIVED' || j.status === 'INGESTING')) {
    return 'ingesting';
  }
  const failed = jobs.find((j) => j.status === 'FAILED');
  if (failed) return `failed: ${failed.error ?? 'unknown error'}`;
  return 'complete';
}

/** Upload + wait for the job to reach COMPLETE (the happy path). */
export async function uploadAndWaitComplete(
  request: APIRequestContext,
  runId: string,
  name = 'telemetry-fixture.parquet',
  bytes: Buffer = FIXTURE_BYTES,
): Promise<void> {
  await uploadViaApi(request, runId, name, bytes);
  await expect
    .poll(() => jobState(request, runId), {
      timeout: 120_000,
      intervals: [2000],
    })
    .toBe('complete');
}

/**
 * Add runs to the explore scope through the run selector dialog: the
 * search filter matches one row per name (unique-per-suite), the
 * checkboxes select, and one "Add N runs" click commits the batch.
 *
 * The checkbox click is dispatched, NOT check()/click(): the dialog opens
 * with a 100ms zoom-in scale, and a programmatic fill→click lands inside
 * that window — the checkbox is still moving on screen
 * (getBoundingClientRect includes the transform), so the synthetic
 * mouseup misses it and no click event fires. Measured: 10/10 missed on
 * the production bundle at machine speed; 0/6 at human timing (250ms
 * settle) with the list height pinned (h-72 — a content-height list let
 * the preview panel resize the translate-centered dialog and re-center it
 * mid-click). The dispatched click travels React's synthetic-event path
 * with no coordinates and no focus side effect; toBeChecked proves the
 * dialog's own onChange ran.
 */
export async function scopeRuns(page: Page, names: string[]) {
  await page.getByRole('button', { name: 'Add run to explore' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (const name of names) {
    await dialog.getByLabel('Search runs').fill(name);
    const checkbox = dialog.getByRole('checkbox', { name });
    await expect(checkbox).toBeVisible();
    await checkbox.dispatchEvent('click');
    await expect(checkbox).toBeChecked();
  }
  await dialog
    .getByRole('button', {
      name: `Add ${names.length} run${names.length === 1 ? '' : 's'}`,
    })
    .click();
  await expect(dialog).toBeHidden();
}

// --- Row-stack helpers (row-plot slice) --------------------------------------
// The flat plot's chips (and their "Remove <label> from plot" buttons) are
// gone: a ROW is the plotted-channel surface now. "The channel is plotted"
// reads as "a row whose legend carries the label exists"; the row's ×
// (aria-label "Remove this row from the plot") removes the WHOLE row —
// per-channel removal lives in the inspector's "Remove from plot".

/**
 * The row of the plot's row stack whose legend carries the given channel
 * label (seriesLabels' "name (unit)" — a row holding two same-label
 * channels disambiguates the second with " — <runName>", which still
 * contains the base label, so substring matching catches both). Scope
 * `base` to the plot region (or the page) and pass the label.
 */
export function rowWithLegend(
  base: Page | Locator,
  label: string,
): Locator {
  return base.locator('[data-row-id]').filter({ hasText: label });
}

/**
 * The FIRST row's chart-container width — the element uPlot measures
 * (TimeseriesPlot's getPlotWidth: the mount div one level above .uplot,
 * inside the row's chart area). A live query's pixel-derived bucket count
 * reads exactly this width, so every width-pinned assertion must measure
 * HERE. The old flat-plot idiom (the canvas's parent spans the pane) no
 * longer holds: the row's legend column takes w-48 of the pane, and the
 * canvas's parent is uPlot's own wrap div.
 *
 * Waits for the canvas to exist first: the row's div commits before
 * uPlot's (passive) effect creates the canvas, and a read in that window
 * would report zero.
 */
export async function firstRowPlotWidth(page: Page): Promise<number> {
  await page.waitForFunction(() => {
    const canvas = document.querySelector('[data-row-id] canvas');
    return (
      canvas !== null && canvas.closest('.uplot')?.parentElement !== null
    );
  });
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-row-id] canvas');
    const mount = canvas?.closest('.uplot')?.parentElement;
    return mount instanceof HTMLElement ? mount.clientWidth : 0;
  });
}
