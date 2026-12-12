import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import AdminPage from './AdminPage';

// The admin surface's contract (v5 design.md; mockup admin-v5.html): the
// Roles table renders the roles with their member chips (users by display
// name, groups with the group: prefix), the Tags table renders the owner
// select and the per-tier grant cells, and the probe prints the compiled
// answer — the effective capabilities and every tier, granted or not.
// Rejected writes surface the server's reason. The urql hooks are stubbed;
// the documents dispatch the mocks by identity.

const {
  probeState,
  addMemberMock,
  removeMemberMock,
  setOwnerMock,
  setGrantMock,
} = vi.hoisted(() => ({
  probeState: {
    current: {
      data: undefined,
      error: undefined,
      fetching: false,
    } as unknown,
  },
  addMemberMock: vi.fn(),
  removeMemberMock: vi.fn(),
  setOwnerMock: vi.fn(),
  setGrantMock: vi.fn(),
}));

const ROLES = {
  data: {
    rbacRoles: [
      { id: 'role-1', name: 'test-writer' },
      { id: 'role-2', name: 'test-viewer' },
    ],
  },
};
const MEMBERS = {
  data: {
    rbacRoleMembers: [
      { roleId: 'role-1', kind: 'USER', member: 'sub-copilot' },
      { roleId: 'role-1', kind: 'GROUP', member: 'test-teams' },
    ],
  },
};
const USERS = {
  data: {
    users: [
      {
        subject: 'sub-copilot',
        email: 'copilot@redata.example',
        name: 'Copilot reData',
      },
    ],
  },
};
const GROUPS = { data: { keycloakGroups: ['test-teams'] } };
const TAGS = {
  data: {
    rbacTags: [
      {
        id: 'tag-1',
        name: 'flight',
        owner: { id: 'role-1', name: 'test-writer' },
      },
    ],
  },
};
const GRANTS = {
  data: {
    rbacTagGrants: [
      {
        tagId: 'tag-1',
        tier: 'UPLOADER',
        role: { id: 'role-1', name: 'test-writer' },
      },
    ],
  },
};
const RUNS = { data: { runs: [{ id: 'run-1', name: 'pf07' }] } };
const SYSTEMS = {
  data: { systems: [{ id: 'sys-1', name: 'pathfinder', groupId: null }] },
};
const PROBE = {
  data: {
    capabilityProbe: {
      subject: 'sub-copilot',
      fullAccess: false,
      tags: [
        { name: 'flight', inheritedFrom: null },
        { name: 'acceptance', inheritedFrom: 'system: pathfinder' },
      ],
      tiers: [
        {
          tier: 'VIEWER',
          granted: true,
          grants: [
            {
              tagName: 'flight',
              roleName: 'test-viewer',
              direct: false,
              groups: ['test-teams'],
            },
          ],
        },
        {
          tier: 'REVIEWER',
          granted: true,
          grants: [
            {
              tagName: 'flight',
              roleName: 'test-writer',
              direct: true,
              groups: [],
            },
          ],
        },
        { tier: 'UPLOADER', granted: false, grants: [] },
        { tier: 'EDITOR', granted: false, grants: [] },
        { tier: 'ADMIN', granted: false, grants: [] },
      ],
      capabilities: ['create-annotation', 'review-lifecycle'],
    },
  },
};

vi.mock('urql', async () => {
  const ops =
    await vi.importActual<typeof import('@/api/operations')>(
      '@/api/operations',
    );
  return {
    useQuery: ({ query, pause }: { query: unknown; pause?: boolean }) => {
      if (query === ops.adminRolesQuery) return [ROLES, vi.fn()];
      if (query === ops.adminRoleMembersQuery) return [MEMBERS, vi.fn()];
      if (query === ops.adminTagsQuery) return [TAGS, vi.fn()];
      if (query === ops.adminTagGrantsQuery) return [GRANTS, vi.fn()];
      if (query === ops.usersQuery) return [USERS, vi.fn()];
      if (query === ops.keycloakGroupsQuery) return [GROUPS, vi.fn()];
      if (query === ops.runsQuery) return [RUNS, vi.fn()];
      if (query === ops.systemsQuery) return [SYSTEMS, vi.fn()];
      if (query === ops.meQuery) {
        return [
          { data: { me: { subject: 'sub-pilot', isAdmin: true } }, fetching: false },
          vi.fn(),
        ];
      }
      if (query === ops.capabilityProbeQuery) {
        if (pause) {
          return [{ data: undefined, error: undefined, fetching: false }, vi.fn()];
        }
        return [probeState.current, vi.fn()];
      }
      return [{ data: undefined, error: undefined, fetching: false }, vi.fn()];
    },
    useMutation: (doc: unknown) => {
      if (doc === ops.addRbacRoleMemberDocument) return [null, addMemberMock];
      if (doc === ops.removeRbacRoleMemberDocument)
        return [null, removeMemberMock];
      if (doc === ops.setRbacTagOwnerDocument) return [null, setOwnerMock];
      if (doc === ops.setRbacTagGrantDocument) return [null, setGrantMock];
      return [null, vi.fn()];
    },
  };
});

beforeEach(() => {
  probeState.current = { data: undefined, error: undefined, fetching: false };
  addMemberMock.mockReset();
  removeMemberMock.mockReset();
  setOwnerMock.mockReset();
  setGrantMock.mockReset();
  addMemberMock.mockResolvedValue({ error: undefined });
  removeMemberMock.mockResolvedValue({ error: undefined });
  setOwnerMock.mockResolvedValue({ error: undefined });
  setGrantMock.mockResolvedValue({ error: undefined });
});

describe('AdminPage', () => {
  it('renders the Roles table with user and group member chips', () => {
    render(
      <MemoryRouter>
        <AdminPage />
      </MemoryRouter>,
    );

    const roles = screen.getByRole('region', { name: 'Roles' });
    expect(roles).toBeTruthy();
    expect(within(roles).getByText('test-writer')).toBeTruthy();
    // The user chip reads the display name; the group chip keeps the
    // group: prefix (membership lives in Keycloak). The chip is the
    // badge around its remove button — the add-member control's item
    // carries the same text, so the chip is pinned through the button.
    const userChip = within(roles).getByRole('button', {
      name: 'Remove Copilot reData from test-writer',
    });
    expect(userChip.parentElement?.textContent).toContain('Copilot reData');
    const groupChip = within(roles).getByRole('button', {
      name: 'Remove group: test-teams from test-writer',
    });
    expect(groupChip.parentElement?.textContent).toContain('group: test-teams');
  });

  it('renders the Tags table with the owner select and the grant cells', () => {
    render(
      <MemoryRouter>
        <AdminPage />
      </MemoryRouter>,
    );

    const tags = screen.getByRole('region', { name: 'Tags' });
    expect(tags).toBeTruthy();
    expect(screen.getByText('flight')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Owner of flight' })).toBeTruthy();
    // The uploader cell carries the granted role's chip; the tiers with
    // no grant read as the empty hint.
    expect(
      screen.getByRole('button', {
        name: 'Revoke test-writer from Uploader on flight',
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('combobox', { name: 'Grant a role Viewer on flight' }),
    ).toBeTruthy();
  });

  it('the add-member control mutates with the encoded kind and member', async () => {
    addMemberMock.mockResolvedValue({ error: undefined });
    render(
      <MemoryRouter>
        <AdminPage />
      </MemoryRouter>,
    );

    const trigger = screen.getByRole('combobox', {
      name: 'Add member to test-writer',
    });
    await userEvent.click(trigger);
    await userEvent.click(
      await screen.findByRole('option', { name: 'Copilot reData' }),
    );
    // The trigger carries the human label, not the encoded pick.
    expect(trigger).toHaveTextContent('Copilot reData');
    const row = trigger.closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(addMemberMock).toHaveBeenCalledTimes(1));
    expect(addMemberMock).toHaveBeenCalledWith({
      roleId: 'role-1',
      kind: 'USER',
      member: 'sub-copilot',
    });
  });

  it('the grant cell revokes with granted false', async () => {
    render(
      <MemoryRouter>
        <AdminPage />
      </MemoryRouter>,
    );

    await userEvent.click(
      screen.getByRole('button', {
        name: 'Revoke test-writer from Uploader on flight',
      }),
    );

    await waitFor(() => expect(setGrantMock).toHaveBeenCalledTimes(1));
    expect(setGrantMock).toHaveBeenCalledWith({
      tagId: 'tag-1',
      tier: 'UPLOADER',
      roleId: 'role-1',
      granted: false,
    });
  });

  it('a rejected write surfaces the server reason', async () => {
    addMemberMock.mockResolvedValue({
      error: { message: 'user not found' },
    });
    render(
      <MemoryRouter>
        <AdminPage />
      </MemoryRouter>,
    );

    const trigger = screen.getByRole('combobox', {
      name: 'Add member to test-writer',
    });
    await userEvent.click(trigger);
    await userEvent.click(
      await screen.findByRole('option', { name: 'Copilot reData' }),
    );
    const row = trigger.closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('user not found')).toBeTruthy();
  });

  it('the probe prints the compiled answer, granted tiers and all', async () => {
    probeState.current = PROBE;
    render(
      <MemoryRouter>
        <AdminPage />
      </MemoryRouter>,
    );

    const probe = screen.getByRole('region', { name: 'Probe' });
    const subject = screen.getByRole('combobox', { name: 'Probe subject' });
    await userEvent.click(subject);
    await userEvent.click(
      await screen.findByRole('option', { name: 'Copilot reData' }),
    );
    const object = screen.getByRole('combobox', { name: 'Probe object' });
    await userEvent.click(object);
    await userEvent.click(
      await screen.findByRole('option', { name: 'run: pf07' }),
    );
    // The triggers carry the human labels, not the encoded values.
    expect(subject).toHaveTextContent('Copilot reData');
    expect(object).toHaveTextContent('run: pf07');
    await userEvent.click(
      screen.getByRole('button', { name: 'Resolve' }),
    );

    // The result rides the paused query: once Resolve sets the variables,
    // the canned answer renders.
    await waitFor(() => {
      expect(probe.textContent).toContain('effective:');
    });
    expect(probe.textContent).toContain('create-annotation, review-lifecycle');
    // The tiers that are NOT granted print too — the compiled answer
    // shows its holes.
    expect(probe.textContent).toContain('Uploader: not granted');
    expect(probe.textContent).toContain(
      'Viewer: flight ← test-viewer (groups: test-teams)',
    );
    expect(probe.textContent).toContain(
      'Reviewer: flight ← test-writer (direct)',
    );
    // The inherited tag names the ancestor it reaches through.
    expect(probe.textContent).toContain('acceptance (via system: pathfinder)');
  });
});
