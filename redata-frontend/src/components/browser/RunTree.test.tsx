import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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
    // aria-expanded instead of claiming to expand.
    renderTree();
    const system = item(/pad one/);
    expect(system).toHaveAttribute('data-expandable', 'false');
    expect(system).not.toHaveAttribute('aria-expanded');
    expect(system.querySelector('button')).toBeNull();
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
