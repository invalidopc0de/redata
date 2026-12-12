import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { COPILOT, createRun, deleteRunById, gql, uniqueName } from './helpers';

// RBAC (v5 design.md): the union resolution enforced at the resolvers.
// The fixture sets up the second actor e2e-side — the realm is never
// touched: copilot signs in through the real IdP form, and the pilot (the
// suite's admin) grants copilot tiers through the v5 admin surface: a
// domain role carrying copilot, a tag the role owns, uploader + reviewer
// granted to the role on the tag, and the tag applied to system A. The
// pins prove the enforcement with real grants: a tagged writer creates
// and annotates on system A but cannot write system B's runs (the reasons
// name the tier and the system), tag management is author-or-admin (the
// REQ-ann.manage amendment), and the union of the two tiers is exactly
// what copilot holds — no ladder.
//
// The systems are shared across suite runs (find-or-create — the
// e2e-systems idiom): roles, tags, grants, and applications upsert
// idempotently, and no pin asserts a state a previous run could not have
// left. Runs are created per test and deleted afterwards.

const ANONYMOUS = { cookies: [], origins: [] };
const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';

const SYSTEM_A = 'rbac-alpha';
const SYSTEM_B = 'rbac-beta';

const LIST_ROLES = `{ rbacRoles { id name } }`;
const LIST_TAGS = `{ rbacTags { id name owner { id } } }`;
const CREATE_ROLE = `mutation($name: String!) { createRbacRole(name: $name) { id name } }`;
const ADD_MEMBER = `mutation($roleId: ID!, $kind: MemberKind!, $member: String!) {
  addRbacRoleMember(roleId: $roleId, kind: $kind, member: $member)
}`;
const CREATE_TAG_DEF = `mutation($name: String!, $ownerRoleId: ID!) {
  createRbacTag(name: $name, ownerRoleId: $ownerRoleId) { id name }
}`;
const SET_GRANT = `mutation($tagId: ID!, $tier: Tier!, $roleId: ID!, $granted: Boolean!) {
  setRbacTagGrant(tagId: $tagId, tier: $tier, roleId: $roleId, granted: $granted)
}`;
const APPLY_TAG = `mutation($tagId: ID!, $objectType: TaggableObject!, $objectId: ID!) {
  applyRbacTag(tagId: $tagId, objectType: $objectType, objectId: $objectId)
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

async function findOrCreateRole(
  request: APIRequestContext,
  name: string,
): Promise<string> {
  const existing = await gql<{ rbacRoles: { id: string; name: string }[] }>(
    request,
    LIST_ROLES,
  );
  const found = existing.rbacRoles.find((r) => r.name === name);
  if (found) return found.id;
  const created = await gql<{ createRbacRole: { id: string } }>(
    request,
    CREATE_ROLE,
    { name },
  );
  return created.createRbacRole.id;
}

async function findOrCreateTag(
  request: APIRequestContext,
  name: string,
  ownerRoleId: string,
): Promise<string> {
  const existing = await gql<{
    rbacTags: { id: string; name: string; owner: { id: string } }[];
  }>(request, LIST_TAGS);
  const found = existing.rbacTags.find((t) => t.name === name);
  if (found) return found.id;
  const created = await gql<{ createRbacTag: { id: string } }>(
    request,
    CREATE_TAG_DEF,
    { name, ownerRoleId },
  );
  return created.createRbacTag.id;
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

    // The second actor's tiers are set e2e-side through the v5 surface:
    // copilot's own subject (me — no guessing among same-email rows)
    // joins a domain role, the role owns a tag, uploader + reviewer are
    // granted to the role on the tag, and the tag sits on system A.
    const copilotApi = await playwright.request.newContext({
      baseURL,
      storageState: await copilotContext.storageState(),
    });
    const me = await gql<{ me: { subject: string } }>(
      copilotApi,
      '{ me { subject } }',
    );
    const copilotSubject = me.me.subject;
    const writerRole = await findOrCreateRole(request, 'rbac-e2e-writer');
    await gql(request, ADD_MEMBER, {
      roleId: writerRole,
      kind: 'USER',
      member: copilotSubject,
    });
    const flightTag = await findOrCreateTag(
      request,
      'rbac-e2e-flight',
      writerRole,
    );
    await gql(request, SET_GRANT, {
      tagId: flightTag,
      tier: 'UPLOADER',
      roleId: writerRole,
      granted: true,
    });
    await gql(request, SET_GRANT, {
      tagId: flightTag,
      tier: 'REVIEWER',
      roleId: writerRole,
      granted: true,
    });
    await gql(request, APPLY_TAG, {
      tagId: flightTag,
      objectType: 'SYSTEM',
      objectId: systemA,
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
  test('a tagged writer writes on their system and not on another\'s', async ({
    env,
    request,
  }) => {
    const { systemA, systemB, runB, copilotApi, copilotPage } = env;

    // The uploader grant works: a run on system A.
    const runA = await createRun(
      copilotApi,
      uniqueName('rbac writer run'),
      systemA,
    );

    // System B: creation, tagging, and deletion are all refused — the
    // reasons name the tier and the system.
    await expect(
      createRun(copilotApi, uniqueName('rbac trespass'), systemB),
    ).rejects.toThrow(/creating a run requires the uploader tier on system/);
    await expect(
      gql(copilotApi, CREATE_TAG, {
        input: {
          runId: runB,
          start: new Date().toISOString(),
          name: 'trespass',
        },
      }),
    ).rejects.toThrow(/creating a tag requires the reviewer tier on system/);
    await expect(gql(copilotApi, DELETE_RUN, { id: runB })).rejects.toThrow(
      /deleting a run requires the admin tier on system/,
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
      renameDialog.getByText(/renaming a run requires the editor tier/),
    ).toBeVisible();

    await deleteRunById(request, runA).catch(() => undefined);
  });

  test('a viewer-only tag grants no write anywhere', async ({ env, request }) => {
    const { systemB, runB, copilotSubject, copilotApi } = env;

    // A second role carrying copilot, a viewer grant on a tag that sits
    // on system B — the tier explicit (system B carries no other tag the
    // fixture could have left).
    const viewerRole = await findOrCreateRole(request, 'rbac-e2e-viewer');
    await gql(request, ADD_MEMBER, {
      roleId: viewerRole,
      kind: 'USER',
      member: copilotSubject,
    });
    const viewTag = await findOrCreateTag(request, 'rbac-e2e-view', viewerRole);
    await gql(request, SET_GRANT, {
      tagId: viewTag,
      tier: 'VIEWER',
      roleId: viewerRole,
      granted: true,
    });
    await gql(request, APPLY_TAG, {
      tagId: viewTag,
      objectType: 'SYSTEM',
      objectId: systemB,
    });

    await expect(
      createRun(copilotApi, uniqueName('rbac viewer run'), systemB),
    ).rejects.toThrow(/creating a run requires the uploader tier on system/);
    await expect(
      gql(copilotApi, CREATE_TAG, {
        input: {
          runId: runB,
          start: new Date().toISOString(),
          name: 'viewer',
        },
      }),
    ).rejects.toThrow(/creating a tag requires the reviewer tier on system/);
    await expect(gql(copilotApi, DELETE_RUN, { id: runB })).rejects.toThrow(
      /deleting a run requires the admin tier on system/,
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
    ).rejects.toThrow(/author or the admin tier/);
    await expect(
      gql(copilotApi, DELETE_TAG, { id: pilotTag.createAnnotation.id }),
    ).rejects.toThrow(/author or the admin tier/);

    // The author manages their own tag — tier-independent.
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
});
