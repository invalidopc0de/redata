import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DiscoveryPane } from './DiscoveryPane';
import { emptyBrowserState, type BrowserState } from '@/lib/browserState';
import {
  loadHiddenPresets,
  loadSavedViews,
  PRESET_VIEWS,
  saveView,
} from '@/lib/savedViews';

// The saved-view chips' removal affordances: a preset's × hides it
// (persisted — v1 has no restore UI), a saved view's × deletes it.
// Removing either leaves the applied filters in place — the pane never
// touches the URL itself. The tree is empty here, so RunTree's lazy
// per-system fetches never fire and no urql provider is needed.

// This jsdom build ships no localStorage; the in-memory stand-in mirrors
// the one savedViews.test.ts installs — the persistence path is part of
// the subject here too.
function installLocalStorageStub(): void {
  let store: Record<string, string> = {};
  const stub = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  } as Storage;
  Object.defineProperty(window, 'localStorage', {
    value: stub,
    configurable: true,
    writable: true,
  });
}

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
  installLocalStorageStub();
});

describe('DiscoveryPane saved-view chips', () => {
  it('hides a preset, persists the hide, and spares the other presets', async () => {
    const user = userEvent.setup();
    const [first, second] = PRESET_VIEWS;
    const { unmount } = renderPane();

    expect(
      screen.getByRole('button', { name: chipName(first.name) }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: `Hide preset ${first.name}` }),
    );
    expect(
      screen.queryByRole('button', { name: chipName(first.name) }),
    ).not.toBeInTheDocument();
    expect(loadHiddenPresets()).toEqual([first.name]);
    // The other preset is untouched.
    expect(
      screen.getByRole('button', { name: chipName(second.name) }),
    ).toBeInTheDocument();

    // The hide persists: a fresh mount still omits the hidden preset.
    unmount();
    renderPane();
    expect(
      screen.queryByRole('button', { name: chipName(first.name) }),
    ).not.toBeInTheDocument();
  });

  it('deletes a saved view and persists the deletion', async () => {
    const user = userEvent.setup();
    saveView('my view', new URLSearchParams('q=HITL'));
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
    expect(loadSavedViews()).toEqual([]);
  });

  it('removing the active view leaves the applied filters in place', async () => {
    const user = userEvent.setup();
    saveView('active view', new URLSearchParams('q=HITL'));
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
});
