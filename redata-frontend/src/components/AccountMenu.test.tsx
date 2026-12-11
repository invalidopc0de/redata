import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { AccountMenu } from './AccountMenu';

// The account menu is navigation now (Settings + Sign out); the token
// surface moved to the settings page, so the menu queries nothing and
// needs no urql stub. The popover is Base UI's (the app's idiom): it owns the
// click-toggle, the Escape/click-away dismiss, and the focus return — the
// pins below hold it to that keyboard story.

function harness() {
  render(
    <MemoryRouter>
      <AccountMenu />
      <button type="button">outside</button>
    </MemoryRouter>,
  );
}

const trigger = () => screen.getByRole('button', { name: 'Account' });

describe('AccountMenu', () => {
  it('the icon opens the menu, announces its state, and holds settings + sign out', async () => {
    const user = userEvent.setup();
    harness();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    const menu = await screen.findByRole('dialog', { name: 'Account menu' });
    expect(menu).toBeTruthy();

    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/settings',
    );
    expect(screen.getByRole('link', { name: 'Sign out' })).toHaveAttribute(
      'href',
      '/auth/logout',
    );
    // The token surface is gone from the menu — it lives on settings now.
    expect(
      screen.queryByRole('heading', { name: 'API tokens' }),
    ).toBeNull();
  });

  it('Escape closes the menu and returns focus to the icon', async () => {
    const user = userEvent.setup();
    harness();
    await user.click(trigger());
    await screen.findByRole('dialog', { name: 'Account menu' });

    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'Account menu' }),
    ).toBeNull();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    // Focus returns to the trigger — the icon is where the keyboard lands.
    expect(document.activeElement).toBe(trigger());
  });

  it('clicking away closes the menu', async () => {
    const user = userEvent.setup();
    harness();
    await user.click(trigger());
    await screen.findByRole('dialog', { name: 'Account menu' });

    await user.click(screen.getByRole('button', { name: 'outside' }));
    expect(
      screen.queryByRole('dialog', { name: 'Account menu' }),
    ).toBeNull();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });
});
