import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { issueApiTokenDocument } from '@/api/operations';
import { AccountMenu } from './AccountMenu';

// The account menu's token surface (auth design: "API tokens"): the urql
// hooks are stubbed here — the full browser journey (issue shows the
// plaintext once, revoke empties the list) is pinned by the e2e. The
// mutation stubs dispatch on the document, so the issue and revoke
// executes stay distinguishable.
const { issueExecute, revokeExecute, refetch } = vi.hoisted(() => ({
  issueExecute: vi.fn(),
  revokeExecute: vi.fn(),
  refetch: vi.fn(),
}));

const ONE_TOKEN = { id: 't1', name: 'ci deploy', createdAt: '2026-12-11T09:00:00Z' };

vi.mock('urql', () => ({
  useQuery: () => [{ data: { apiTokens: [ONE_TOKEN] }, fetching: false }, refetch],
  useMutation: (doc: unknown) =>
    doc === issueApiTokenDocument
      ? [{ fetching: false }, issueExecute]
      : [{ fetching: false }, revokeExecute],
}));

function harness() {
  render(
    <MemoryRouter>
      <AccountMenu />
    </MemoryRouter>,
  );
}

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Account' }));
  await screen.findByRole('heading', { name: 'API tokens' });
}

describe('AccountMenu', () => {
  it('lists the account tokens with a revoke action each', async () => {
    harness();
    await openMenu();

    expect(screen.getByText('ci deploy')).toBeTruthy();
    revokeExecute.mockResolvedValue({ data: { revokeApiToken: true } });
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Revoke ci deploy' }));
    await waitFor(() =>
      expect(revokeExecute).toHaveBeenCalledWith({ id: 't1' }),
    );
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  });

  it('issues a token and shows the plaintext once, with a copy affordance', async () => {
    harness();
    await openMenu();

    issueExecute.mockResolvedValue({
      data: {
        issueApiToken: {
          token: ONE_TOKEN,
          plaintext: 'plaintext-shown-once',
        },
      },
    });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Name'), 'ci deploy');
    await user.click(screen.getByRole('button', { name: 'Issue' }));

    await screen.findByText('plaintext-shown-once');
    expect(screen.getByRole('button', { name: 'Copy the new token' })).toBeTruthy();
    expect(issueExecute).toHaveBeenCalledWith({ name: 'ci deploy' });

    // Dismiss clears the one-time plaintext from the surface.
    await user.click(screen.getByRole('button', { name: 'Dismiss the new token' }));
    await waitFor(() =>
      expect(screen.queryByText('plaintext-shown-once')).toBeNull(),
    );
  });
});
