import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RunTree, type RunTreeProps } from './RunTree';
import type { MatchableRun } from '@/lib/runMatch';
import type { GroupNode, SystemNode } from '@/lib/treeModel';

// Amendment A4's hierarchy pins: the tree renders its tiers — groups →
// systems → day groups → runs, with Recent as its own section — stepping
// one indent group per depth, aria-level tracking the true tier, and no
// caret on the run leaves. The count chip's visible text joins the row's
// accessible name (the axe label-content-name-mismatch fix).

const NOW = new Date('2026-12-10T12:00:00Z');

function makeRun(id: string, name: string, systemId?: string): MatchableRun {
  return {
    id,
    name,
    createdAt: NOW.toISOString(),
    system: systemId ? { id: systemId, name: 'pad one' } : null,
    properties: [],
  };
}

const SYSTEM: SystemNode = {
  systemId: 's1',
  name: 'pad one',
  groupId: null,
  runCount: 2,
};

/** The number of indent groups wrapping a row — the visual tier depth. */
function groupDepth(el: Element): number {
  const tree = el.closest('[role="tree"]');
  let depth = 0;
  let p = el.parentElement;
  while (p && tree && p !== tree) {
    if (p.getAttribute('role') === 'group') depth++;
    p = p.parentElement;
  }
  return depth;
}

function renderTree(overrides: Partial<RunTreeProps> = {}) {
  const runsBySystem = new Map([
    [
      's1',
      [makeRun('r1', 'flight a', 's1'), makeRun('r2', 'flight b', 's1')],
    ],
  ]);
  render(
    <RunTree
      roots={[]}
      ungrouped={[SYSTEM]}
      runsBySystem={runsBySystem}
      recent={[makeRun('r9', 'lone run')]}
      favoriteSystems={[]}
      onToggleFavorite={vi.fn()}
      filtering
      selectedGroup=""
      selectedSystem=""
      onSelectGroup={vi.fn()}
      onSelectSystem={vi.fn()}
      fromIso={undefined}
      metaRev={0}
      now={NOW}
      selectedRunId=""
      onSelectRun={vi.fn()}
      expanded={{ recent: true }}
      onToggleExpand={vi.fn()}
      {...overrides}
    />,
  );
}

const item = (name: RegExp) => screen.getByRole('treeitem', { name });

describe('RunTree tiers (amendment A4)', () => {
  it('steps system, day, and run one indent tier per depth', () => {
    renderTree();
    const system = item(/pad one/);
    expect(system).toHaveAttribute('aria-level', '1');
    expect(groupDepth(system)).toBe(0);

    const day = item(/Today/);
    expect(day).toHaveAttribute('aria-level', '2');
    expect(groupDepth(day)).toBe(1);

    const run = item(/flight a/);
    expect(run).toHaveAttribute('aria-level', '3');
    expect(groupDepth(run)).toBe(2);
  });

  it('carries no caret on the run leaves', () => {
    renderTree();
    expect(item(/flight a/).querySelector('button')).toBeNull();
  });

  it('renders the leaf spacer, not a dead caret, under forced expansion', () => {
    // Filtering force-expands, so a disclosure caret would be a control that
    // does nothing (CR-4): the row shows the leaf spacer and drops
    // aria-expanded instead of claiming to expand. (The favorite star is
    // no caret — it stays a live control either way.)
    renderTree();
    const system = item(/pad one/);
    expect(system).toHaveAttribute('data-expandable', 'false');
    expect(system).not.toHaveAttribute('aria-expanded');
    expect(
      within(system).queryByRole('button', {
        name: /^(Expand|Collapse) pad one$/,
      }),
    ).toBeNull();
  });

  it('gives a user-controlled system its caret back while browsing', () => {
    // Browsing (no filter, no scope), system collapsed: the caret is live
    // again. The lazy children stay unmounted, so no query runs.
    renderTree({ filtering: false, expanded: {} });
    const system = item(/pad one/);
    expect(system).toHaveAttribute('data-expandable', 'true');
    expect(system).toHaveAttribute('aria-expanded', 'false');
    within(system).getByRole('button', { name: 'Expand pad one' });
  });

  it('joins the count chip’s visible text to the row’s accessible name', () => {
    renderTree();
    const system = item(/pad one/);
    const labelIds = (system.getAttribute('aria-labelledby') ?? '').split(' ');
    expect(labelIds).toHaveLength(2);
    const countEl = document.getElementById(labelIds[1]);
    expect(countEl?.textContent).toContain('2');
    expect(countEl?.textContent).toContain('runs');
  });

  it('keeps the recent smart list its own section', () => {
    renderTree();
    const recent = item(/Recent runs/);
    expect(recent).toHaveAttribute('aria-level', '1');
    expect(groupDepth(recent)).toBe(0);

    const lone = item(/lone run/);
    expect(lone).toHaveAttribute('aria-level', '2');
    expect(groupDepth(lone)).toBe(1);
    // The system-less run lives ONLY under Recent — never at the tree's
    // top level, never inside a system's group.
    expect(lone.closest('[role="group"]')?.id).toBe('tree-group-recent');
    expect(
      screen.getAllByRole('treeitem', { name: /lone run/ }),
    ).toHaveLength(1);
  });

  it('steps every tier of a grouped forest', () => {
    const group: GroupNode = {
      groupId: 'g1',
      name: 'launch sites',
      parentId: null,
      systemCount: 1,
      runCount: 2,
      children: [],
      systems: [SYSTEM],
    };
    renderTree({ roots: [group], ungrouped: [] });
    const groupItem = item(/launch sites/);
    expect(groupItem).toHaveAttribute('aria-level', '1');
    expect(groupDepth(groupItem)).toBe(0);

    const system = item(/pad one/);
    expect(system).toHaveAttribute('aria-level', '2');
    expect(groupDepth(system)).toBe(1);

    const day = item(/Today/);
    expect(day).toHaveAttribute('aria-level', '3');
    expect(groupDepth(day)).toBe(2);

    const run = item(/flight a/);
    expect(run).toHaveAttribute('aria-level', '4');
    expect(groupDepth(run)).toBe(3);
  });
});

describe('RunTree review-round pins', () => {
  it('namespaces the Recent mirror keys apart from the tree', () => {
    renderTree();
    // The tree's run (under system s1) and the Recent mirror's run carry
    // distinct node keys, so a run shown in both never renders two
    // tabIndex=0 rows under one key (CR-3).
    expect(item(/flight a/)).toHaveAttribute('data-node-key', 'run:r1');
    expect(item(/lone run/)).toHaveAttribute('data-node-key', 'recent-run:r9');
  });

  it('renders a run shown in both Recent and its branch under distinct keys', () => {
    const shared = makeRun('r1', 'flight a', 's1');
    renderTree({
      runsBySystem: new Map([['s1', [shared]]]),
      recent: [shared],
    });
    const copies = screen.getAllByRole('treeitem', { name: /flight a/ });
    expect(copies).toHaveLength(2);
    const keys = copies.map((c) => c.getAttribute('data-node-key')).sort();
    expect(keys).toEqual(['recent-run:r1', 'run:r1']);
  });

  it('says "Nothing under this scope" for a stale drill-in scope', () => {
    renderTree({
      roots: [],
      ungrouped: [],
      recent: [],
      filtering: false,
      selectedGroup: 'g-gone',
      onClearFilters: vi.fn(),
    });
    expect(screen.getByText('Nothing under this scope.')).toBeVisible();
    screen.getByRole('button', { name: 'Clear all' });
  });

  it('shows the scope notice even while Recent still has runs', () => {
    renderTree({
      roots: [],
      ungrouped: [],
      recent: [makeRun('r9', 'lone run')],
      filtering: false,
      selectedGroup: 'g-gone',
      expanded: {},
      onClearFilters: vi.fn(),
    });
    expect(screen.getByText('Nothing under this scope.')).toBeVisible();
  });
});

describe('RunTree favorite systems', () => {
  /** A tree with s1 favorited, browsing mode, the section open. */
  const favTree = (overrides: Partial<RunTreeProps> = {}) =>
    renderTree({
      favoriteSystems: ['s1'],
      filtering: false,
      expanded: { favorites: true },
      ...overrides,
    });

  const nodeKeys = () =>
    [...document.querySelectorAll('[data-node-key]')].map((el) =>
      el.getAttribute('data-node-key'),
    );

  it('puts the favorited system at the very top, mirrored above Recent', () => {
    favTree();
    const keys = nodeKeys();
    // The section is the tree's first row; the mirror copy sits inside it,
    // above Recent and above the system's own position in the forest.
    expect(keys[0]).toBe('favorites');
    expect(keys.indexOf('fav-system:s1')).toBeLessThan(keys.indexOf('recent'));
    expect(keys.indexOf('fav-system:s1')).toBeLessThan(
      keys.indexOf('system:s1'),
    );
    // The mirror is the section's child: one tier under it, in its group.
    const mirror = document.querySelector('[data-node-key="fav-system:s1"]');
    expect(mirror).toHaveAttribute('aria-level', '2');
    expect(mirror?.closest('[role="group"]')?.id).toBe('tree-group-favorites');
  });

  it('orders the section in star order', () => {
    const s2: SystemNode = {
      systemId: 's2',
      name: 'pad two',
      groupId: null,
      runCount: 0,
    };
    renderTree({
      ungrouped: [SYSTEM, s2],
      favoriteSystems: ['s2', 's1'],
      filtering: false,
      expanded: { favorites: true },
    });
    const group = document.querySelector('#tree-group-favorites');
    expect(group).not.toBeNull();
    const names = within(group as HTMLElement)
      .getAllByRole('treeitem')
      .map((t) => t.textContent ?? '');
    expect(names[0]).toContain('pad two');
    expect(names[1]).toContain('pad one');
  });

  it('has no Favorites section at all when nothing is favorited', () => {
    renderTree();
    expect(
      screen.queryByRole('treeitem', { name: 'Favorites' }),
    ).toBeNull();
    expect(document.querySelector('#tree-group-favorites')).toBeNull();
  });

  it('keeps both copies under distinct node keys (the CR-3 idiom)', () => {
    // Filtering force-expands, so both copies' runs render: the tree's
    // `run:<id>` and the mirror's `fav-run:<id>` — a run shown in both
    // never renders twice under one node key.
    renderTree({ favoriteSystems: ['s1'], expanded: { favorites: true } });
    const copies = screen.getAllByRole('treeitem', { name: /flight a/ });
    expect(copies).toHaveLength(2);
    const keys = copies
      .map((c) => c.getAttribute('data-node-key'))
      .sort();
    expect(keys).toEqual(['fav-run:r1', 'run:r1']);
    expect(
      document.querySelectorAll('[data-node-key="system:s1"]'),
    ).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-node-key="fav-system:s1"]'),
    ).toHaveLength(1);
  });

  it('keeps the star a sibling of the caret, never nested in it', () => {
    renderTree({ filtering: false, expanded: {} });
    const star = screen.getByRole('button', { name: 'Favorite pad one' });
    const caret = screen.getByRole('button', { name: 'Expand pad one' });
    expect(caret.contains(star)).toBe(false);
    expect(star.contains(caret)).toBe(false);
    // Both live in the row (the treeitem).
    expect(star.closest('[role="treeitem"]')).toBe(
      caret.closest('[role="treeitem"]'),
    );
  });

  it('offers the star on every copy, pressed for the favorited system', async () => {
    const onToggleFavorite = vi.fn();
    favTree({ onToggleFavorite });
    // Both copies carry the star, pressed alike — the same system.
    const stars = screen.getAllByRole('button', {
      name: 'Unfavorite pad one',
    });
    expect(stars).toHaveLength(2);
    for (const star of stars) {
      expect(star).toHaveAttribute('aria-pressed', 'true');
    }
    await userEvent.click(stars[0]);
    expect(onToggleFavorite).toHaveBeenCalledWith('s1');
  });

  it('names the star on an unfavorited system "Favorite <name>"', () => {
    renderTree({ filtering: false, expanded: {} });
    const star = screen.getByRole('button', { name: 'Favorite pad one' });
    expect(star).toHaveAttribute('aria-pressed', 'false');
    expect(
      screen.queryByRole('button', { name: 'Unfavorite pad one' }),
    ).toBeNull();
  });

  it('treats both copies as the same system: selection marks them alike', async () => {
    const onSelectSystem = vi.fn();
    // Filtering (not browsing) keeps the forced expansion on the
    // filtered-rows path — the mirror's lazy fetch (and its urql
    // provider, absent in this harness) never mounts.
    favTree({
      onSelectSystem,
      selectedSystem: 's1',
      filtering: true,
      expanded: { favorites: true },
    });
    const rows = screen.getAllByRole('treeitem', { name: /pad one/ });
    expect(rows).toHaveLength(2);
    // The drill-in scope (selectedSystem) marks BOTH copies — the
    // selection is the system, not the copy.
    for (const row of rows) {
      expect(row.className).toContain('bg-accent');
    }
    // And either copy's click selects the same system.
    await userEvent.click(rows[0]);
    await userEvent.click(rows[1]);
    expect(onSelectSystem).toHaveBeenNthCalledWith(1, 's1');
    expect(onSelectSystem).toHaveBeenNthCalledWith(2, 's1');
  });
});
