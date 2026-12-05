import type {APIRequestContext, Page} from '@playwright/test';

let suiteCounter = 0;

/** Unique-per-test run name so tests stay independent on a shared dev DB. */
export function uniqueName(base: string): string {
  suiteCounter += 1;
  return `${base} ${Date.now().toString(36)}-${suiteCounter}`;
}

/** Minimal GraphQL call against the instance under test (API-level setup). */
export async function gql<T>(
  request: APIRequestContext,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const res = await request.post('/query', {data: {query, variables: variables ?? {}}});
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(body.errors)}`);
  }
  return body.data as T;
}

export async function createRun(request: APIRequestContext, name: string): Promise<string> {
  const data = await gql<{ createRun: { id: string } }>(
    request,
    'mutation($input: NewRun!) { createRun(input: $input) { id } }',
    { input: { name } },
  );
  return data.createRun.id;
}

export async function deleteRunById(request: APIRequestContext, id: string): Promise<void> {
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
