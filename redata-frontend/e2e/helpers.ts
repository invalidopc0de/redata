import type { APIRequestContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

let suiteCounter = 0;

/** Unique-per-test run name so tests stay independent on a shared dev DB. */
export function uniqueName(base: string): string {
  suiteCounter += 1;
  return `${base} ${Date.now().toString(36)}-${suiteCounter}`;
}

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

/** Local-calendar YYYY-MM-DD, offset by whole days (date-input fills). */
export function localDateString(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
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
