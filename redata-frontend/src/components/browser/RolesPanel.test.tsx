import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  meQuery,
  rolesQuery,
  setRoleDocument,
  usersQuery,
} from '@/api/operations';
import { RolesPanel } from './RolesPanel';

// The roles panel (auth design: "Roles"): the urql hooks are stubbed here
// — the full browser journey (user picker, dropdown round-trip, the
// panel's absence for non-admins) is pinned by the e2e. The query stub
// dispatches on the document; the roles data ignores the pause flags so
// the rows render without a user selection.
const mocks = vi.hoisted(() => ({
  isAdmin: true,
  setRoleExecute: vi.fn(),
  rolesRefetch: vi.fn(),
}));

const USER = {
  subject: 'copilot-subject',
  email: 'copilot@redata.example',
  name: 'Copilot reData',
};

const GROUPS = [
  {
    groupId: 'g1',
    name: 'Launch Sites',
    parentId: null,
    systemCount: 1,
    runCount: 0,
  },
];

const SYSTEMS = [{ id: 's1', name: 'pad alpha', groupId: 'g1' }];

const ROLES = [
  {
    scopeType: 'INSTANCE' as const,
    scopeId: null,
    role: 'ADMIN' as const,
    effectiveRole: 'ADMIN' as const,
    inheritedFromType: null,
    inheritedFromId: null,
  },
  {
    scopeType: 'GROUP' as const,
    scopeId: 'g1',
    role: null,
    effectiveRole: 'EDITOR' as const,
    inheritedFromType: 'INSTANCE' as const,
    inheritedFromId: null,
  },
  {
    scopeType: 'SYSTEM' as const,
    scopeId: 's1',
    role: 'EDITOR' as const,
    effectiveRole: 'EDITOR' as const,
    inheritedFromType: null,
    inheritedFromId: null,
  },
];

vi.mock('urql', () => ({
  useQuery: (opts: { query: unknown }) => {
    if (opts.query === meQuery) {
      return [
        { data: { me: { isAdmin: mocks.isAdmin } }, fetching: false },
        vi.fn(),
      ];
    }
    if (opts.query === usersQuery) {
      return [{ data: { users: [USER] }, fetching: false }, vi.fn()];
    }
    if (opts.query === rolesQuery) {
      return [{ data: { roles: ROLES }, fetching: false }, mocks.rolesRefetch];
    }
    return [{ data: undefined, fetching: false }, vi.fn()];
  },
  useMutation: (doc: unknown) =>
    doc === setRoleDocument
      ? [{ fetching: false }, mocks.setRoleExecute]
      : [{ fetching: false }, vi.fn()],
}));

function harness() {
  return render(<RolesPanel groups={GROUPS} systems={SYSTEMS} />);
}

async function openPanel() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Roles' }));
}

describe('RolesPanel', () => {
  it('renders nothing for non-admins', () => {
    mocks.isAdmin = false;
    const { container } = harness();
    expect(container.innerHTML).toBe('');
  });

  it('shows every scope with its role and the inherited-state hint', async () => {
    mocks.isAdmin = true;
    harness();
    await openPanel();

    // The instance, group, and system rows.
    expect(screen.getByText('All systems')).toBeTruthy();
    expect(screen.getByText('Launch Sites')).toBeTruthy();
    expect(screen.getByText('pad alpha')).toBeTruthy();

    // The provenance hints: set here (instance + system), inherited
    // instance-wide (the group, which carries no row of its own).
    expect(screen.getAllByText('set here')).toHaveLength(2);
    expect(screen.getByText('inherited instance-wide')).toBeTruthy();

    // The dropdowns carry deterministic accessible names.
    expect(
      screen.getByRole('combobox', { name: 'Role for All systems' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('combobox', { name: 'Role for pad alpha' }),
    ).toBeTruthy();
  });

  it('sets the selected user\'s role and surfaces a rejection verbatim', async () => {
    mocks.isAdmin = true;
    harness();
    const user = userEvent.setup();
    await openPanel();

    // Pick the user the roles apply to.
    await user.click(screen.getByRole('combobox', { name: 'User to manage' }));
    await user.click(await screen.findByRole('option', { name: 'Copilot reData' }));

    // Change the system row's dropdown: the mutation carries the selected
    // user, the scope, and the new role.
    mocks.setRoleExecute.mockResolvedValue({
      data: { setRole: true },
      error: undefined,
    });
    await user.click(screen.getByRole('combobox', { name: 'Role for pad alpha' }));
    await user.click(await screen.findByRole('option', { name: 'Admin' }));
    await waitFor(() =>
      expect(mocks.setRoleExecute).toHaveBeenCalledWith({
        subject: 'copilot-subject',
        scopeType: 'SYSTEM',
        scopeId: 's1',
        role: 'ADMIN',
      }),
    );
    await waitFor(() => expect(mocks.rolesRefetch).toHaveBeenCalled());

    // A rejection surfaces the server's reason verbatim (visible Alert;
    // the sr-only announcement rides the same string).
    mocks.setRoleExecute.mockResolvedValue({
      data: undefined,
      error: { message: 'managing roles requires the instance admin role' },
    });
    await user.click(screen.getByRole('combobox', { name: 'Role for All systems' }));
    await user.click(await screen.findByRole('option', { name: 'Viewer' }));
    await screen.findByText('managing roles requires the instance admin role');
  });
});
