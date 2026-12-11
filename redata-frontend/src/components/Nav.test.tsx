import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import Nav from './Nav';

// The New Run action (in the nav) queries the systems list and mutates the
// createRun document, and the account menu queries and mutates the API
// tokens; the urql hooks are stubbed here — the flows themselves are pinned
// by their own tests and the browser e2e.
vi.mock('urql', () => ({
  useQuery: () => [
    { data: { systems: [], apiTokens: [] }, fetching: false },
    vi.fn(),
  ],
  useMutation: () => [{ fetching: false }, vi.fn()],
}));

function harness() {
  render(
    <MemoryRouter>
      <Nav />
    </MemoryRouter>,
  );
}

describe('Nav', () => {
  it('links the primary routes and the docs app', () => {
    harness();

    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Explore' })).toHaveAttribute('href', '/explore');

    // The docs site is a separate app the server mounts at /docs
    // (REDATA_DOCS_DIR) — a full navigation, not a client route, so a
    // plain anchor with the mount's trailing slash.
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', '/docs/');

    // Sign out is a full navigation too: the server revokes the session
    // and lands on the login page.
    expect(screen.getByRole('link', { name: 'Sign out' })).toHaveAttribute(
      'href',
      '/auth/logout',
    );

    // The account menu (API tokens) sits in the right cluster, beside
    // sign-out — the nav only renders inside the walled app, so it is an
    // authenticated-only surface.
    expect(
      screen.getByRole('button', { name: 'Account' }),
    ).toBeTruthy();
  });

  it('marks the current route with aria-current and titles the tab', () => {
    // The runs surface is the default route.
    render(
      <MemoryRouter>
        <Nav />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Explore' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(document.title).toBe('Runs — re:Data');
  });

  it('the Explore route carries its own aria-current and title', () => {
    render(
      <MemoryRouter initialEntries={['/explore']}>
        <Nav />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Explore' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Runs' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(document.title).toBe('Explore — re:Data');
  });

  it('closes the left group, immediately after the Explore link', () => {
    harness();
    // Creating a run is reachable from every page: the action sits at the
    // left group's end, right after the Explore link.
    const explore = screen.getByRole('link', { name: 'Explore' });
    const button = screen.getByRole('button', { name: 'New Run' });
    expect(explore.nextElementSibling).toBe(button);
  });
});

describe('Nav shortcuts quick guide (CDR item 11)', () => {
  // The guide mirrors the ADOPTED gesture set (Mark's constraint: no
  // shortcuts for interactions the app doesn't have) — the pin below
  // asserts every adopted token appears, so the list cannot silently drift
  // from item 10's keys or item 12's gesture map.

  const openGuide = () => screen.findByRole('dialog', { name: 'Keyboard shortcuts' });

  it('sits in the right cluster, right after the Docs link', () => {
    harness();
    // The kit bar's right cluster order is DocsLink → app-specific items
    // → account menu (DESIGN.md "Top bar"), so the guide sits between
    // Docs and the identity chip.
    const button = screen.getByRole('button', {
      name: 'Keyboard shortcuts',
    });
    const docs = screen.getByRole('link', { name: 'Docs' });
    const siblings = [...docs.parentElement!.children];
    expect(siblings.indexOf(button)).toBe(siblings.indexOf(docs) + 1);
  });

  it('the button opens the guide; clicking again closes it', async () => {
    const user = userEvent.setup();
    harness();
    await user.click(
      screen.getByRole('button', { name: 'Keyboard shortcuts' }),
    );
    await openGuide();
    await user.click(
      screen.getByRole('button', { name: 'Keyboard shortcuts' }),
    );
    expect(
      screen.queryByRole('dialog', { name: 'Keyboard shortcuts' }),
    ).toBeNull();
  });

  it('lists every adopted shortcut, sectioned Explore plot / Rows / Tree', async () => {
    const user = userEvent.setup();
    harness();
    await user.click(
      screen.getByRole('button', { name: 'Keyboard shortcuts' }),
    );
    const guide = await openGuide();
    for (const title of ['Explore plot', 'Rows', 'Tree']) {
      expect(guide.textContent).toContain(title);
    }
    // Every adopted token: item 10's keys, item 12's gesture map (wheel
    // and middle-drag PAN; Ctrl/Cmd+wheel and the drags zoom), and the
    // tree's own keys.
    const tokens = [...guide.querySelectorAll('kbd')].map((k) => k.textContent);
    for (const token of [
      'f', 'F', 'i', 'I', '+', 'o', 'O', '-', 'c', 'C',
      'Ctrl', 'Cmd', 'wheel', 'drag', 'middle drag',
      'Enter', '↑', '↓', 'Home', 'End', 'Space', 'Delete', 'Backspace',
      'Escape',
    ]) {
      expect(tokens, `the guide lists ${token}`).toContain(token);
    }
  });

  it('the ? key opens it', async () => {
    harness();
    fireEvent.keyDown(document.body, { key: '?' });
    await openGuide();
  });

  it('a text input keeps typing "?" — the tree filter never opens the guide', () => {
    harness();
    const input = document.createElement('input');
    document.body.append(input);
    try {
      input.focus();
      fireEvent.keyDown(input, { key: '?' });
      expect(
        screen.queryByRole('dialog', { name: 'Keyboard shortcuts' }),
      ).toBeNull();
    } finally {
      input.remove();
    }
  });

  it('an open dialog swallows the ? key', () => {
    harness();
    // The guard reads the DOM contract (Radix renders this role on every
    // app dialog and popover) — a bare dialog node pins it.
    const blocker = document.createElement('div');
    blocker.setAttribute('role', 'dialog');
    document.body.append(blocker);
    try {
      fireEvent.keyDown(document.body, { key: '?' });
      expect(
        screen.queryByRole('dialog', { name: 'Keyboard shortcuts' }),
      ).toBeNull();
    } finally {
      blocker.remove();
    }
  });
});
