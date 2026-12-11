import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { COPILOT, createRun, deleteRunById, gql, uniqueName } from './helpers';

// RBAC (auth design: "Roles"): the matrix enforced at the resolvers. The
// fixture sets up the second actor e2e-side — the realm is never touched:
// copilot signs in through the real IdP form, and the pilot (the suite's
// admin) grants copilot the editor role on one system via the setRole
// mutation. The pins prove the enforcement with real role rows: an editor
// on system A cannot write system B's runs (and the surface says why), a
// viewer cannot write, tag management is author-or-admin (the
// REQ-ann.manage amendment), and the Roles panel is admin-only.
//
// The systems are shared across suite runs (find-or-create — the
// e2e-systems idiom): role rows upsert idempotently, and no pin asserts a
// state a previous run could not have left. Runs are created per test and
// deleted afterwards.

const ANONYMOUS = { cookies: [], origins: [] };
const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

const SYSTEM_A = 'rbac-alpha';
const SYSTEM_B = 'rbac-beta';

const SET_ROLE = `mutation($subject: ID!, $scopeType: RoleScope!, $scopeId: ID, $role: Role) {
  setRole(subject: $subject, scopeType: $scopeType, scopeId: $scopeId, role: $role)
}`;
const CREATE_SYSTEM = `mutation($input: NewSystem!) { createSystem(input: $input) { id } }`;
const DELETE_RUN = `mutation($id: ID!) { deleteRun(id: $id) }`;
const CREATE_TAG = `mutation($input: AnnotationInput!) { createAnnotation(input: $input) { id } }`;
const UPDATE_TAG = `mutation($id: ID!, $name: String) { updateAnnotation(id: $id, name: $name) { id name } }`;
const DELETE_TAG = `mutation($id: ID!) { deleteAnnotation(id: $id) }`;

async function findOrCreateSystem(
  request: APIRequestContext,
  name: string,
): Promise<string> {
  const existing = await gql<{ systems: { id: string; name: string }[] }>(
    request,
    '{ systems { id name } }',
  );
  const found = existing.systems.find((s) => s.name === name);
  if (found) return found.id;
  const created = await gql<{ createSystem: { id: string } }>(
    request,
    CREATE_SYSTEM,
    { input: { name } },
  );
  return created.createSystem.id;
}

type RbacEnv = {
  systemA: string;
  systemB: string;
  runB: string;
  copilotSubject: string;
  copilotPage: Page;
  copilotApi: APIRequestContext;
};

const test = base.extend<RbacEnv>({
  // The fixture callback's second argument is Playwright's `use`; the
  // react-hooks lint reads a call named `use` as a hook, so it carries a
  // different name here.
  env: async ({ browser, request, playwright }, apply) => {
    const systemA = await findOrCreateSystem(request, SYSTEM_A);
    const systemB = await findOrCreateSystem(request, SYSTEM_B);
    const runB = await createRun(request, uniqueName('rbac run'), systemB);

    // Copilot signs in through the real IdP form — an explicitly anonymous
    // context, because the config-level storageState would otherwise hand
    // it the pilot session.
    const copilotContext = await browser.newContext({ storageState: ANONYMOUS });
    const copilotPage = await copilotContext.newPage();
    await copilotPage.goto('/login');
    await copilotPage.getByRole('link', { name: 'Sign in' }).click();
    await copilotPage.fill('#username', COPILOT.username);
    await copilotPage.fill('#password', COPILOT.password);
    await copilotPage.click('#kc-login');
    await expect(
      copilotPage.getByRole('button', { name: 'Account' }),
    ).toBeVisible();

    // The second actor's roles are set e2e-side, via the admin's setRole:
    // copilot's own subject (me — no guessing among same-email rows),
    // editor on system A only.
    const copilotApi = await playwright.request.newContext({
      baseURL,
      storageState: await copilotContext.storageState(),
    });
    const me = await gql<{ me: { subject: string } }>(
      copilotApi,
      '{ me { subject } }',
    );
    const copilotSubject = me.me.subject;
    await gql(request, SET_ROLE, {
      subject: copilotSubject,
      scopeType: 'SYSTEM',
      scopeId: systemA,
      role: 'EDITOR',
    });

    await apply({
      systemA,
      systemB,
      runB,
      copilotSubject,
      copilotPage,
      copilotApi,
    });

    // Best effort: the run goes; the systems are shared deploy data.
    await deleteRunById(request, runB).catch(() => undefined);
    await copilotApi.dispose();
    await copilotContext.close();
  },
});

test.describe('RBAC enforcement', () => {
  test("an editor writes on their system and not on another's", async ({
    env,
    request,
  }) => {
    const { systemA, systemB, runB, copilotApi, copilotPage } = env;

    // The editor grant works: a run on system A.
    const runA = await createRun(
      copilotApi,
      uniqueName('rbac editor run'),
      systemA,
    );

    // System B: creation, tagging, and deletion are all refused — the
    // reasons name the role and the system.
    await expect(
      createRun(copilotApi, uniqueName('rbac trespass'), systemB),
    ).rejects.toThrow(/creating a run requires the editor role on system/);
    await expect(
      gql(copilotApi, CREATE_TAG, {
        input: {
          runId: runB,
          start: new Date().toISOString(),
          name: 'trespass',
        },
      }),
    ).rejects.toThrow(/creating a tag requires the editor role on system/);
    await expect(gql(copilotApi, DELETE_RUN, { id: runB })).rejects.toThrow(
      /deleting a run requires the admin role on system/,
    );

    // The UI says why too: the rename dialog keeps the run and shows the
    // server's reason verbatim.
    await copilotPage.goto(`/?run=${runB}`);
    await copilotPage
      .getByRole('button', { name: 'Rename', exact: true })
      .click();
    const renameDialog = copilotPage.getByRole('dialog', {
      name: 'Rename run',
    });
    await renameDialog.getByLabel('Name').fill('trespass rename');
    await renameDialog.getByRole('button', { name: 'Save' }).click();
    await expect(
      renameDialog.getByText(/renaming a run requires the editor role/),
    ).toBeVisible();

    await deleteRunById(request, runA).catch(() => undefined);
  });

  test('a viewer cannot write anywhere', async ({ env, request }) => {
    const { systemB, runB, copilotSubject, copilotApi } = env;

    // An explicit viewer role on system B (the fixture left copilot with
    // none there; this makes the tier explicit).
    await gql(request, SET_ROLE, {
      subject: copilotSubject,
      scopeType: 'SYSTEM',
      scopeId: systemB,
      role: 'VIEWER',
    });

    await expect(
      createRun(copilotApi, uniqueName('rbac viewer run'), systemB),
    ).rejects.toThrow(/creating a run requires the editor role on system/);
    await expect(
      gql(copilotApi, CREATE_TAG, {
        input: {
          runId: runB,
          start: new Date().toISOString(),
          name: 'viewer',
        },
      }),
    ).rejects.toThrow(/creating a tag requires the editor role on system/);
    await expect(gql(copilotApi, DELETE_RUN, { id: runB })).rejects.toThrow(
      /deleting a run requires the admin role on system/,
    );
    // Management surfaces stay instance-admin-only.
    await expect(
      gql(copilotApi, CREATE_SYSTEM, {
        input: { name: uniqueName('rbac viewer system') },
      }),
    ).rejects.toThrow(/creating a system requires the instance admin role/);
  });

  test('tag management is author-or-admin', async ({ env, request }) => {
    const { systemA, runB, copilotApi } = env;
    const start = new Date().toISOString();

    // The pilot's tag on system B's run.
    const pilotTag = await gql<{ createAnnotation: { id: string } }>(
      request,
      CREATE_TAG,
      { input: { runId: runB, start, name: 'pilot tag' } },
    );

    // A non-author cannot manage it — not even to delete.
    await expect(
      gql(copilotApi, UPDATE_TAG, {
        id: pilotTag.createAnnotation.id,
        name: 'hijack',
      }),
    ).rejects.toThrow(/author or the admin role/);
    await expect(
      gql(copilotApi, DELETE_TAG, { id: pilotTag.createAnnotation.id }),
    ).rejects.toThrow(/author or the admin role/);

    // The author manages their own tag — role-independent.
    const runA = await createRun(
      copilotApi,
      uniqueName('rbac author run'),
      systemA,
    );
    const ownTag = await gql<{ createAnnotation: { id: string } }>(
      copilotApi,
      CREATE_TAG,
      { input: { runId: runA, start, name: 'copilot tag' } },
    );
    const updated = await gql<{ updateAnnotation: { name: string } }>(
      copilotApi,
      UPDATE_TAG,
      { id: ownTag.createAnnotation.id, name: 'copilot tag (edited)' },
    );
    expect(updated.updateAnnotation.name).toBe('copilot tag (edited)');

    // An admin (the pilot, instance-wide) manages anyone's tag.
    await gql(request, UPDATE_TAG, {
      id: ownTag.createAnnotation.id,
      name: 'pilot edited it',
    });
    await gql(request, DELETE_TAG, { id: ownTag.createAnnotation.id });

    await deleteRunById(request, runA).catch(() => undefined);
  });

  test('the Roles panel is absent for non-admins and round-trips for admins', async ({
    env,
    page,
  }) => {
    const { copilotPage } = env;

    // Non-admin: no panel at all.
    await copilotPage.goto('/');
    await expect(
      copilotPage.getByRole('region', { name: 'Roles' }),
    ).toHaveCount(0);

    // Admin: the panel opens, the dropdowns carry the selected user's
    // roles, and a change round-trips through a reload.
    await page.goto('/');
    const panel = page.getByRole('region', { name: 'Roles' });
    await expect(panel).toHaveCount(1);
    await panel.getByRole('button', { name: 'Roles' }).click();
    await page.getByRole('combobox', { name: 'User to manage' }).click();
    await page.getByRole('option', { name: 'Copilot reData' }).click();

    const systemBSelect = page.getByRole('combobox', {
      name: `Role for ${SYSTEM_B}`,
    });
    await systemBSelect.click();
    await page.getByRole('option', { name: 'Viewer' }).click();
    // The refetch settles the dropdown on the new value.
    await expect(systemBSelect).toContainText('Viewer');

    // Reload: the row is still there — the role persisted server-side.
    await page.reload();
    await page
      .getByRole('region', { name: 'Roles' })
      .getByRole('button', { name: 'Roles' })
      .click();
    await page.getByRole('combobox', { name: 'User to manage' }).click();
    await page.getByRole('option', { name: 'Copilot reData' }).click();
    await expect(
      page.getByRole('combobox', { name: `Role for ${SYSTEM_B}` }),
    ).toContainText('Viewer');
  });
});
