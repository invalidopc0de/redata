import { test as base, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { COPILOT, expectNoViolations, gql } from './helpers';

// The admin surface (v5 design.md; mockup admin-v5.html): the nav tab
// renders for instance admins only, the wall rejects the path for everyone
// else, and the page's roles/tags/probe tables manage and print the
// access model. The fixture signs copilot in through the real IdP form
// (the same idiom the rbac spec uses) so the wall-rejection pin and the
// member chip have a real second actor. Roles, tags, and the system are
// shared deploy data — find-or-create (the e2e-systems idiom: the schema
// has no deleteSystem), and no pin asserts a state a previous run could
// not have left.

const ANONYMOUS = { cookies: [], origins: [] };

const SYSTEM_NAME = 'rbac-admin-sys';
const ROLE_NAME = 'rbac-admin-e2e';
const TAG_NAME = 'rbac-admin-e2e-tag';

const LIST_ROLES = `{ rbacRoles { id name } }`;
const LIST_TAGS = `{ rbacTags { id name owner { id } } }`;
const LIST_SYSTEMS = `{ systems { id name } }`;
const CREATE_ROLE = `mutation($name: String!) { createRbacRole(name: $name) { id name } }`;
const CREATE_TAG = `mutation($name: String!, $ownerRoleId: ID!) {
  createRbacTag(name: $name, ownerRoleId: $ownerRoleId) { id name }
}`;
const APPLY_TAG = `mutation($tagId: ID!, $objectType: TaggableObject!, $objectId: ID!) {
  applyRbacTag(tagId: $tagId, objectType: $objectType, objectId: $objectId)
}`;
const CREATE_SYSTEM = `mutation($input: NewSystem!) { createSystem(input: $input) { id } }`;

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
    CREATE_TAG,
    { name, ownerRoleId },
  );
  return created.createRbacTag.id;
}

async function findOrCreateSystem(
  request: APIRequestContext,
  name: string,
): Promise<string> {
  const existing = await gql<{ systems: { id: string; name: string }[] }>(
    request,
    LIST_SYSTEMS,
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

type AdminEnv = {
  copilotPage: Page;
};

const test = base.extend<AdminEnv>({
  env: async ({ browser }, apply) => {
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

    await apply({ copilotPage });
    await copilotContext.close();
  },
});

test.describe('the admin surface', () => {
  test('the instance admin sees the tab and the page', async ({ page }) => {
    // The pilot (the suite's admin, REDATA_ADMIN_EMAIL) sees the tab; the
    // page loads its three sections and carries its own title.
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Admin' })).toBeVisible();

    await page.getByRole('link', { name: 'Admin' }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page).toHaveTitle('Admin — re:Data');
    await expect(
      page.getByRole('region', { name: 'Roles' }),
    ).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tags' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Probe' })).toBeVisible();

    // The admin surface is accessible: no axe violations on the page.
    await expectNoViolations(page);
  });

  test('the wall rejects /admin for a non-admin', async ({ env }) => {
    // Copilot navigates straight to the path: the server's wall sends the
    // navigation home before the app ever renders the page, and the tab
    // never renders for them.
    await env.copilotPage.goto('/admin');
    await expect(env.copilotPage).toHaveURL(/\/$/);
    await expect(
      env.copilotPage.getByRole('link', { name: 'Admin' }),
    ).toHaveCount(0);
  });

  test('members and grants round-trip through the page, and the probe compiles', async ({
    page,
    request,
  }) => {
    // The fixture data: a role, a tag the role owns, and a system the tag
    // sits on (find-or-create — shared deploy data; the mutations are
    // idempotent, so repeated runs land in the same state).
    const roleId = await findOrCreateRole(request, ROLE_NAME);
    const tagId = await findOrCreateTag(request, TAG_NAME, roleId);
    const systemId = await findOrCreateSystem(request, SYSTEM_NAME);
    await gql(request, APPLY_TAG, {
      tagId,
      objectType: 'SYSTEM',
      objectId: systemId,
    });

    await page.goto('/admin');
    await expect(page.getByRole('region', { name: 'Roles' })).toBeVisible();

    // Add copilot to the role through the add-member control: the user
    // option carries copilot's display name (the users list), and the
    // chip appears once the mutation lands.
    const addSelect = page.getByRole('combobox', {
      name: `Add member to ${ROLE_NAME}`,
    });
    // A native option is hidden until the select opens — the wait is for
    // the users list to have loaded (the option attached), not for the
    // option to be visible.
    const copilotOption = addSelect
      .locator('option')
      .filter({ hasText: /copilot/i })
      .first();
    await copilotOption.waitFor({ state: 'attached' });
    const copilotValue = await copilotOption.getAttribute('value');
    expect(copilotValue).toMatch(/^USER:/);
    await addSelect.selectOption(copilotValue!);
    // One Add button per role row — the one beside the select (its cell
    // holds exactly the two controls).
    await addSelect
      .locator('..')
      .getByRole('button', { name: 'Add' })
      .click();
    const memberChip = page.getByRole('button', {
      name: new RegExp(`Remove .* from ${ROLE_NAME}`),
    });
    await expect(memberChip.first()).toBeVisible();

    // Grant copilot's role the viewer tier on the tag through the grant
    // cell — idempotent across runs: if a previous run left the grant,
    // the chip is already there.
    const revoke = page.getByRole('button', {
      name: `Revoke ${ROLE_NAME} from Viewer on ${TAG_NAME}`,
    });
    if ((await revoke.count()) === 0) {
      await page
        .getByRole('combobox', {
          name: `Grant a role Viewer on ${TAG_NAME}`,
        })
        .selectOption(roleId);
    }
    await expect(revoke).toBeVisible();

    // The probe compiles the answer: copilot on the tagged system holds
    // viewer through the tag — and the tiers that are not granted print
    // too (the compiled answer shows its holes).
    const subjectSelect = page.getByRole('combobox', {
      name: 'Probe subject',
    });
    const subjectOption = subjectSelect
      .locator('option')
      .filter({ hasText: /copilot/i })
      .first();
    await subjectOption.waitFor({ state: 'attached' });
    const subjectValue = await subjectOption.getAttribute('value');
    expect(subjectValue).toBeTruthy();
    await subjectSelect.selectOption(subjectValue!);
    await page
      .getByRole('combobox', { name: 'Probe object' })
      .selectOption(`SYSTEM:${systemId}`);
    await page.getByRole('button', { name: 'Resolve' }).click();
    const result = page
      .getByRole('region', { name: 'Probe' })
      .getByRole('status');
    await expect(result).toContainText(`Viewer: ${TAG_NAME} ← ${ROLE_NAME}`);
    await expect(result).toContainText('Uploader: not granted');

    // Revoke the grant: the chip leaves the cell, and the probe prints
    // the hole where viewer was.
    await revoke.click();
    await expect(revoke).toHaveCount(0);
    await page.getByRole('button', { name: 'Resolve' }).click();
    await expect(result).toContainText('Viewer: not granted');

    // Clean up the member (the role, tag, and system are shared deploy
    // data and stay find-or-create stable).
    await memberChip.first().click();
    await expect(memberChip).toHaveCount(0);
  });
});
