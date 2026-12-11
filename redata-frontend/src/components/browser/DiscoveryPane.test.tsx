import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { putStateDocument, userStateQuery } from '@/api/operations';
import { emptyBrowserState, type BrowserState } from '@/lib/browserState';
import { PRESET_VIEWS } from '@/lib/savedViews';
import { DiscoveryPane } from './DiscoveryPane';

// The discovery pane's per-user state surface (auth design: "Per-user
// state"): saved-view chips' removal affordances and the save dialog,
// against the state bundle. The urql hooks are stubbed over an in-memory
// fake server — putState writes the bundle, the state query reads it
// back — so a fresh mount sees what the write stored (the persistence
// path the old localStorage harness exercised). The tree is empty here,
// so RunTree's lazy per-system fetches never fire.

const fake = vi.hoisted(() => ({
  state: {
    favorites: [] as string[],
    views: [] as { name: string; params: string }[],
    hiddenPresets: [] as string[],
  },
}));

vi.mock('urql', () => ({
  useQuery: (opts: { query: unknown }) => {
    if (opts.query === userStateQuery) {
      return [{ data: { state: fake.state }, fetching: false }, vi.fn()];
    }
    return [{ data: undefined, fetching: false }, vi.fn()];
  },
  useMutation: (doc: unknown) =>
    doc === putStateDocument
      ? [
          { fetching: false },
          async (vars: {
            input: {
              favorites: string[];
              views: { name: string; params: string }[];
              hiddenPresets: string[];
            };
          }) => {
            fake.state = {
              favorites: vars.input.favorites,
              views: vars.input.views,
              hiddenPresets: vars.input.hiddenPresets,
            };
            return { data: { putState: fake.state }, error: undefined };
          },
        ]
      : [{ fetching: false }, vi.fn()],
}));

/** The chip's accessible name is exactly the view name; the removal
 *  buttons' names merely contain it, so an anchored regex tells them
 *  apart. */
const chipName = (name: string) => new RegExp(`^${name}$`);

function renderPane(state: Partial<BrowserState> = {}) {
  const handlers = {
    onChange: vi.fn(),
    onSelectRun: vi.fn(),
    onClearAll: vi.fn(),
    onSelectGroup: vi.fn(),
    onSelectSystem: vi.fn(),
    onApplyView: vi.fn(),
    onClearView: vi.fn(),
    onSaveView: vi.fn(),
  };
  const view = render(
    <DiscoveryPane
      state={{ ...emptyBrowserState, ...state }}
      {...handlers}
      groupName={() => ''}
      systemName={() => ''}
      roots={[]}
      ungrouped={[]}
      runsBySystem={new Map()}
      recent={[]}
      filtering={false}
      selectedGroup=""
      selectedSystem=""
      fromIso="2026-01-01T00:00:00Z"
      metaRev={0}
      now={new Date('2026-01-15T00:00:00Z')}
      truncated={false}
      fetchedCount={0}
      loading={false}
    />,
  );
  return { ...view, handlers };
}

beforeEach(() => {
  fake.state = { favorites: [], views: [], hiddenPresets: [] };
});

describe('DiscoveryPane saved-view chips', () => {
  it('hides a preset, writes the hide, and spares the other presets', async () => {
    const user = userEvent.setup();
    const [first, second] = PRESET_VIEWS;
    const { unmount } = renderPane();

    expect(
      screen.getByRole('button', { name: chipName(first.name) }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: `Hide preset ${first.name}` }),
    );
    // Optimistic: the chip is gone at once, and the whole bundle rides
    // the write.
    expect(
      screen.queryByRole('button', { name: chipName(first.name) }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(fake.state.hiddenPresets).toEqual([first.name]),
    );
    // The other preset is untouched.
    expect(
      screen.getByRole('button', { name: chipName(second.name) }),
    ).toBeInTheDocument();

    // The hide persists: a fresh mount reads the server bundle back.
    unmount();
    renderPane();
    expect(
      screen.queryByRole('button', { name: chipName(first.name) }),
    ).not.toBeInTheDocument();
  });

  it('deletes a saved view and writes the deletion', async () => {
    const user = userEvent.setup();
    fake.state.views = [{ name: 'my view', params: 'q=HITL' }];
    renderPane();

    expect(
      screen.getByRole('button', { name: chipName('my view') }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Delete saved view my view' }),
    );
    expect(
      screen.queryByRole('button', { name: chipName('my view') }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(fake.state.views).toEqual([]));
  });

  it('removing the active view leaves the applied filters in place', async () => {
    const user = userEvent.setup();
    fake.state.views = [{ name: 'active view', params: 'q=HITL' }];
    const { handlers } = renderPane({ view: 'active view', q: 'HITL' });

    const chip = screen.getByRole('button', {
      name: chipName('active view'),
    });
    expect(chip).toHaveAttribute('aria-pressed', 'true');

    await user.click(
      screen.getByRole('button', { name: 'Delete saved view active view' }),
    );
    expect(
      screen.queryByRole('button', { name: chipName('active view') }),
    ).not.toBeInTheDocument();
    // The chip's disappearance is the only feedback: the pane never
    // touches the URL on removal, so the filters stay applied.
    expect(handlers.onChange).not.toHaveBeenCalled();
    expect(handlers.onClearView).not.toHaveBeenCalled();
  });

  it('saves a view through the dialog and the write lands', async () => {
    const user = userEvent.setup();
    const { handlers } = renderPane({ q: 'HITL' });

    await user.click(screen.getByRole('button', { name: 'Save view' }));
    await user.type(screen.getByLabelText('View name'), 'my view');
    await user.click(
      screen.getByRole('button', { name: /^Save$/ }),
    );

    await screen.findByRole('button', { name: chipName('my view') });
    await waitFor(() =>
      expect(fake.state.views).toEqual([{ name: 'my view', params: 'q=HITL' }]),
    );
    expect(handlers.onSaveView).toHaveBeenCalledWith('my view');
  });
});

describe('DiscoveryPane state surface', () => {
  it('never touches localStorage — the bundle rides the server state', () => {
    // This jsdom build ships no localStorage; a pane that still read the
    // pre-cutover keys would throw here instead of rendering.
    expect(window.localStorage).toBeUndefined();
    renderPane();
    expect(
      screen.getByRole('button', { name: chipName(PRESET_VIEWS[0].name) }),
    ).toBeInTheDocument();
  });
});
