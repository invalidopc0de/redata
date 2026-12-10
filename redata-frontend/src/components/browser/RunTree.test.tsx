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

  it('carries no caret on the run leaves; expandable tiers do', () => {
    renderTree();
    expect(item(/flight a/).querySelector('button')).toBeNull();
    // The system row's caret carries the Expand/Collapse naming idiom
    // (filtering mode force-expands, so it reads "Collapse" here — the
    // matcher accepts either state).
    within(item(/pad one/)).getByRole('button', {
      name: /^(Expand|Collapse) pad one$/,
    });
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
