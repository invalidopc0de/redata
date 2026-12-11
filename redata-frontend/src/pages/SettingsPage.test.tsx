import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { issueApiTokenDocument } from '@/api/operations';
import SettingsPage from './SettingsPage';

// The settings page (the settings round): the user settings surface and its
// API tokens section — the token flow that lived in the account menu moved
// here. The urql hooks are stubbed (the issue and revoke executes stay
// distinguishable by document; the nav's systems query rides the same stub);
// the full browser journey is pinned by e2e. The page's guard is the wall it
// inherits — the server's public-path check and the client's 401 wrapper —
// pinned anonymous-side by the e2e wall pins.

const { issueExecute, revokeExecute, refetch } = vi.hoisted(() => ({
  issueExecute: vi.fn(),
  revokeExecute: vi.fn(),
  refetch: vi.fn(),
}));

const ONE_TOKEN = {
  id: 't1',
  name: 'ci deploy',
  createdAt: '2026-12-11T09:00:00Z',
};

vi.mock('urql', () => ({
  useQuery: () => [
    { data: { systems: [], apiTokens: [ONE_TOKEN] }, fetching: false },
    refetch,
  ],
  useMutation: (doc: unknown) =>
    doc === issueApiTokenDocument
      ? [{ fetching: false }, issueExecute]
      : [{ fetching: false }, revokeExecute],
}));

function harness() {
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <SettingsPage />
    </MemoryRouter>,
  );
}

describe('SettingsPage', () => {
  it('renders the user settings surface, titled, with its API tokens section', () => {
    harness();
    expect(
      screen.getByRole('heading', { level: 1, name: 'User Settings' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'API tokens' })).toBeTruthy();
  });

  it('lists the account tokens with a revoke action each', async () => {
    harness();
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
    expect(
      screen.getByRole('button', { name: 'Copy the new token' }),
    ).toBeTruthy();
    expect(issueExecute).toHaveBeenCalledWith({ name: 'ci deploy' });

    // Dismiss clears the one-time plaintext from the surface.
    await user.click(
      screen.getByRole('button', { name: 'Dismiss the new token' }),
    );
    await waitFor(() =>
      expect(screen.queryByText('plaintext-shown-once')).toBeNull(),
    );
  });
});
