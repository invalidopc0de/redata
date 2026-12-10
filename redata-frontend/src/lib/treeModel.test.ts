import { describe, expect, it } from 'vitest';
import {
  assembleGroups,
  groupRunsByDay,
  recentRuns,
  type FlatGroup,
  type FlatSystem,
} from './treeModel';
import type { MatchableRun } from './runMatch';

const g = (
  groupId: string,
  name: string,
  parentId: string | null = null,
  systemCount = 0,
  runCount = 0,
): FlatGroup => ({ groupId, name, parentId, systemCount, runCount });

const s = (id: string, name: string, groupId: string | null = null): FlatSystem => ({
  id,
  name,
  groupId,
});

const run = (id: string, createdAt: string, systemId?: string): MatchableRun => ({
  id,
  name: id,
  createdAt,
  system: systemId ? { id: systemId, name: systemId } : null,
  properties: [],
});

describe('assembleGroups', () => {
  it('builds roots with nested subgroups and systems, sorted by name', () => {
    const groups = [
      g('launch', 'Launch Sites', null, 2, 5),
      g('pad-a', 'Pad A', 'launch', 1, 3),
      g('bench', 'Bench', null, 1, 0),
    ];
    const systems = [s('s1', 'rack-1', 'pad-a'), s('s2', 'bench-rack', 'bench')];
    const { roots, ungrouped } = assembleGroups(groups, systems, new Map());

    expect(roots.map((r) => r.name)).toEqual(['Bench', 'Launch Sites']);
    const launch = roots.find((r) => r.name === 'Launch Sites')!;
    expect(launch.children.map((c) => c.name)).toEqual(['Pad A']);
    expect(launch.systems).toEqual([]);
    expect(launch.children[0].systems.map((x) => x.name)).toEqual(['rack-1']);
    expect(ungrouped).toEqual([]);
  });

  it('puts ungrouped systems at the implicit root, after the groups', () => {
    const groups = [g('launch', 'Launch Sites')];
    const systems = [s('s1', 'loose', null), s('s2', 'also-loose', null)];
    const { roots, ungrouped } = assembleGroups(groups, systems, new Map());
    expect(roots).toHaveLength(1);
    expect(ungrouped.map((x) => x.name)).toEqual(['also-loose', 'loose']);
  });

  it('overlays per-system run counts from the fetched set', () => {
    const groups = [g('launch', 'Launch Sites')];
    const systems = [s('s1', 'rack', 'launch')];
    const counts = new Map([['s1', 7]]);
    const { roots } = assembleGroups(groups, systems, counts);
    expect(roots[0].systems[0].runCount).toBe(7);
  });

  it('a system whose group row is missing drops to the implicit root', () => {
    const groups: FlatGroup[] = [];
    const systems = [s('s1', 'orphan', 'missing-group')];
    const { roots, ungrouped } = assembleGroups(groups, systems, new Map());
    expect(roots).toEqual([]);
    expect(ungrouped.map((x) => x.name)).toEqual(['orphan']);
  });

  it('keeps the server subtree rollups on the group rows', () => {
    const groups = [g('launch', 'Launch Sites', null, 2, 5)];
    const { roots } = assembleGroups(groups, [], new Map());
    expect(roots[0].systemCount).toBe(2);
    expect(roots[0].runCount).toBe(5);
  });
});

describe('groupRunsByDay', () => {
  const now = new Date('2026-12-10T12:00:00');

  it('labels Today and Yesterday, dates otherwise, newest day first', () => {
    const runs = [
      run('r3', '2026-12-10T01:00:00'),
      run('r2', '2026-12-09T01:00:00'),
      run('r1', '2026-12-08T01:00:00'),
    ];
    const days = groupRunsByDay(runs, now);
    expect(days.map((d) => d.label)).toEqual(['Today', 'Yesterday', '2026-12-08']);
    expect(days[0].runs.map((r) => r.id)).toEqual(['r3']);
  });

  it('keeps the server order within a day', () => {
    const runs = [
      run('r1', '2026-12-10T01:00:00'),
      run('r2', '2026-12-10T02:00:00'),
    ];
    const days = groupRunsByDay(runs, now);
    expect(days).toHaveLength(1);
    expect(days[0].runs.map((r) => r.id)).toEqual(['r1', 'r2']);
  });

  it('an empty set groups to nothing', () => {
    expect(groupRunsByDay([], now)).toEqual([]);
  });
});

describe('recentRuns', () => {
  it('takes the top N by created, newest first', () => {
    const runs = [
      run('r1', '2026-12-01T00:00:00Z'),
      run('r2', '2026-12-03T00:00:00Z'),
      run('r3', '2026-12-02T00:00:00Z'),
    ];
    expect(recentRuns(runs, 2).map((r) => r.id)).toEqual(['r2', 'r3']);
  });

  it('fewer than the limit returns everything', () => {
    const runs = [run('r1', '2026-12-01T00:00:00Z')];
    expect(recentRuns(runs, 5)).toHaveLength(1);
  });
});
