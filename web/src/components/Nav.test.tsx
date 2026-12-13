import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import Nav from './Nav';

// The New Run action (in the nav) queries the systems list and mutates the
// createRun document; the me query drives the Admin tab's visibility and
// the account chip's identity; the urql hooks are stubbed here — the flows
// themselves are pinned by their own tests and the browser e2e. The account
// menu is navigation now (settings + sign out), so it queries nothing.
const { navState } = vi.hoisted(() => ({
  navState: {
    isAdmin: false,
    // A realistic OIDC subject: the chip must never show it.
    subject: 'd2f43079-09ac-4f66-9403-9ed0ebdfe943',
    name: 'Pilot' as string | null,
    email: 'pilot@redata.example' as string | null,
  },
}));

vi.mock('urql', async () => {
  const ops =
    await vi.importActual<typeof import('@/api/operations')>(
      '@/api/operations',
    );
  return {
    useQuery: ({ query }: { query: unknown }) => {
      if (query === ops.meQuery) {
        return [
          {
            data: {
              me: {
                subject: navState.subject,
                isAdmin: navState.isAdmin,
                name: navState.name,
                email: navState.email,
              },
            },
            fetching: false,
          },
          vi.fn(),
        ];
      }
      return [
        { data: { systems: [], apiTokens: [] }, fetching: false },
        vi.fn(),
      ];
    },
    useMutation: () => [{ fetching: false }, vi.fn()],
  };
});

function harness() {
  render(
    <MemoryRouter>
      <Nav />
    </MemoryRouter>,
  );
}

describe('Nav', () => {
  beforeEach(() => {
    navState.isAdmin = false;
    navState.name = 'Pilot';
    navState.email = 'pilot@redata.example';
  });

  it('links the primary routes and the docs app', () => {
    harness();

    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Explore' })).toHaveAttribute('href', '/explore');
    expect(screen.getByRole('link', { name: 'Reviews' })).toHaveAttribute('href', '/reviews');

    // The docs site is a separate app the server mounts at /docs
    // (REDATA_DOCS_DIR) — a full navigation, not a client route, so a
    // plain anchor with the mount's trailing slash. The kit's DocsLink
    // is an icon button: the label rides title/aria-label, not visible
    // text.
    expect(
      screen.getByRole('link', { name: 'User guide' }),
    ).toHaveAttribute('href', '/docs/');

    // Sign out is no longer a direct nav link — it lives inside the
    // account menu (the kit's UserMenu identity chip), so the right
    // cluster ends there. The nav only renders inside the walled app, so
    // the menu is an authenticated-only surface. The trigger's accessible
    // name is computed from its content (kit convention: visible text and
    // name always agree), hence the /Account menu/ query.
    expect(screen.queryByRole('link', { name: 'Sign out' })).toBeNull();
    expect(
      screen.getByRole('button', { name: /Account menu/i }),
    ).toBeTruthy();
  });

  it('the account chip shows the display identity, not the subject', async () => {
    const user = userEvent.setup();
    harness();
    // The chip carries the auth user row's display name; the subject
    // UUID never reaches the bar. (The trigger's accessible name is the
    // content — name plus the kit's sr-only menu context — so the
    // identity is pinned by the chip's own text.)
    const chip = screen.getByRole('button', { name: /Account menu/ });
    expect(chip).toHaveTextContent('Pilot');
    expect(chip).not.toHaveTextContent(navState.subject);

    // The menu's identity label pairs the name with the subject as the
    // sublabel — the one identity that never changes.
    await user.click(chip);
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveTextContent(navState.subject);
  });

  it('the chip falls back name → email → subject', () => {
    // No name: the email stands in.
    navState.name = null;
    const { unmount } = render(
      <MemoryRouter>
        <Nav />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole('button', { name: /Account menu/ }),
    ).toHaveTextContent('pilot@redata.example');
    unmount();

    // Neither name nor email: the subject is the last resort.
    navState.email = null;
    render(
      <MemoryRouter>
        <Nav />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole('button', { name: /Account menu/ }),
    ).toHaveTextContent(navState.subject);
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

  it('the Reviews route carries its own aria-current and title', () => {
    render(
      <MemoryRouter initialEntries={['/reviews']}>
        <Nav />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Reviews' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Runs' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(document.title).toBe('Reviews — re:Data');
  });

  it('closes the left group, immediately after the Reviews link', () => {
    harness();
    // Creating a run is reachable from every page: the action sits at the
    // left group's end, right after the Reviews link. (For instance
    // admins the Admin tab sits between them — the wall rejects /admin
    // for everyone else, so the tab never leads anywhere for them.)
    const reviews = screen.getByRole('link', { name: 'Reviews' });
    const button = screen.getByRole('button', { name: 'New Run' });
    expect(reviews.nextElementSibling).toBe(button);
  });

  it('renders the Admin tab for instance admins only', () => {
    navState.isAdmin = false;
    const { unmount } = render(
      <MemoryRouter>
        <Nav />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    unmount();

    navState.isAdmin = true;
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Nav />
      </MemoryRouter>,
    );
    const admin = screen.getByRole('link', { name: 'Admin' });
    expect(admin).toHaveAttribute('href', '/admin');
    expect(admin).toHaveAttribute('aria-current', 'page');
    expect(document.title).toBe('Admin — re:Data');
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
    const docs = screen.getByRole('link', { name: 'User guide' });
    const siblings = [...docs.parentElement!.children];
    expect(siblings.indexOf(button)).toBe(siblings.indexOf(docs) + 1);
  });

  it('the account menu carries the settings route and the sign-out round trip', async () => {
    const user = userEvent.setup();
    harness();
    await user.click(
      screen.getByRole('button', { name: /Account menu/i }),
    );
    expect(
      await screen.findByRole('menuitem', { name: 'Settings' }),
    ).toBeTruthy();
    expect(
      await screen.findByRole('menuitem', { name: 'Sign out' }),
    ).toBeTruthy();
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
