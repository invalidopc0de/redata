import { describe, expect, it } from 'vitest';
import {
  clusterMarkers,
  formatSpanDuration,
  formatTagStamp,
  visibleTagsForRow,
  type Tag,
} from './tags';

// The tag domain's pure rules (annotations design D5 + the PDR's fifth
// decision): the visibility filter, the dense-anchor clustering, and the
// list's renderings.

const tag = (over: Partial<Tag> & Pick<Tag, 'id'>): Tag => ({
  runId: 'run-1',
  channelId: null,
  start: '2026-12-10T08:00:00.000000Z',
  end: null,
  name: 'tag',
  metadata: [],
  createdAt: '2026-12-10T08:00:00Z',
  updatedAt: '2026-12-10T08:00:00Z',
  ...over,
});

describe('visibleTagsForRow (design D5)', () => {
  const runLevel = tag({ id: 't-run' });
  const linked = tag({ id: 't-linked', channelId: 'ch-a' });
  const other = tag({ id: 't-other', channelId: 'ch-b' });

  it('renders a run-level tag on EVERY row of its run', () => {
    // The row carries neither of the linked tags' channels — a run-level
    // tag still renders (it is about the run, not a channel).
    const visible = visibleTagsForRow([runLevel, linked, other], ['ch-z'], []);
    expect(visible.map((t) => t.id)).toEqual(['t-run']);
  });

  it('renders a channel-linked tag only on rows carrying its channel', () => {
    const inRow = visibleTagsForRow(
      [runLevel, linked, other],
      ['ch-a', 'ch-z'],
      [],
    );
    expect(inRow.map((t) => t.id)).toEqual(['t-run', 't-linked']);

    const notInRow = visibleTagsForRow([runLevel, linked, other], ['ch-z'], []);
    expect(notInRow.map((t) => t.id)).toEqual(['t-run']);
  });

  it("hides a hidden channel's linked tags, but not the run-level ones", () => {
    // The per-channel toggle means "this channel is not on screen"; its
    // annotations go with it.
    const visible = visibleTagsForRow(
      [runLevel, linked, other],
      ['ch-a', 'ch-b'],
      ['ch-a'],
    );
    expect(visible.map((t) => t.id)).toEqual(['t-run', 't-other']);
  });

  it('passes an empty set through', () => {
    expect(visibleTagsForRow([], ['ch-a'], [])).toEqual([]);
  });
});

describe("clusterMarkers (the PDR's fifth decision)", () => {
  it('clusters nothing when empty', () => {
    expect(clusterMarkers([], 10)).toEqual([]);
  });

  it('keeps distant slots separate', () => {
    const clusters = clusterMarkers(
      [
        { id: 'a', x: 0 },
        { id: 'b', x: 100 },
      ],
      10,
    );
    expect(clusters).toHaveLength(2);
    expect(clusters[0].ids).toEqual(['a']);
    expect(clusters[1].ids).toEqual(['b']);
  });

  it('collapses overlapping slots into one count badge at the mean', () => {
    const clusters = clusterMarkers(
      [
        { id: 'a', x: 10 },
        { id: 'b', x: 12 },
        { id: 'c', x: 14 },
      ],
      10,
    );
    expect(clusters).toHaveLength(1);
    expect(clusters[0].ids).toEqual(['a', 'b', 'c']);
    expect(clusters[0].x).toBeCloseTo(12);
  });

  it('chains a tight pile however many tags it holds', () => {
    // Single linkage: each slot within the threshold of the running
    // group's last slot joins it — 0..30 at 9px steps is one cluster.
    const slots = [0, 9, 18, 27, 36].map((x, i) => ({
      id: `s${i}`,
      x,
    }));
    const clusters = clusterMarkers(slots, 10);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].ids).toHaveLength(5);
  });

  it('sorts by x before grouping (input order is irrelevant)', () => {
    const clusters = clusterMarkers(
      [
        { id: 'c', x: 14 },
        { id: 'a', x: 10 },
        { id: 'b', x: 12 },
      ],
      10,
    );
    expect(clusters).toHaveLength(1);
    expect(clusters[0].ids).toEqual(['a', 'b', 'c']);
  });
});

describe('formatTagStamp', () => {
  it('renders the anchor through the shared UTC formatter', () => {
    const stamp = formatTagStamp('2026-12-10T08:00:00.123456Z');
    expect(stamp).not.toBe('—');
    expect(stamp).toContain('2026');
  });

  it('reads an em dash for an unparseable anchor (defense, not a path)', () => {
    expect(formatTagStamp('not-a-time')).toBe('—');
  });
});

describe('formatSpanDuration', () => {
  it('keeps sub-second spans in milliseconds', () => {
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T08:00:00.500Z'),
    ).toBe('500ms');
  });

  it('coarsens above a second', () => {
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T08:00:05Z'),
    ).toBe('5s');
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T08:00:01.500Z'),
    ).toBe('1.5s');
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T08:01:30Z'),
    ).toBe('1m 30s');
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T10:05:00Z'),
    ).toBe('2h 5m');
  });

  it('carries a rounding bump into the next unit instead of printing "60s"', () => {
    // 59.95s rounds to a full minute: the minute carries (CR-ann-9) — and
    // so does an hour-boundary bump (3599.95s is 1h 0m, not "60m 0s").
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T08:00:59.950Z'),
    ).toBe('1m 0s');
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T08:59:59.950Z'),
    ).toBe('1h 0m');
    // One tick below the boundary stays in seconds (59.94s rounds to 59.9).
    expect(
      formatSpanDuration('2026-12-10T08:00:00Z', '2026-12-10T08:00:59.940Z'),
    ).toBe('59.9s');
  });

  it('reads an em dash for an inverted or unparseable span', () => {
    expect(
      formatSpanDuration('2026-12-10T09:00:00Z', '2026-12-10T08:00:00Z'),
    ).toBe('—');
    expect(formatSpanDuration('garbage', '2026-12-10T08:00:00Z')).toBe('—');
  });
});
