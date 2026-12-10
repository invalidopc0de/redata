// Tag domain helpers (the annotations slice): the visibility rule (design
// D5), the dense-anchor clustering (the PDR's fifth decision), and the
// list's stamp/duration renderings. Pure functions — the overlay and the
// inspector render from these, and the unit tests pin them.
import type { AnnotationsQuery } from './generated/graphql';
import { formatEpochMsUtc, parseEpochUs } from './timeseries';

/**
 * One tag as every tag operation returns it — the live query and the
 * snapshot's frozen set share the shape (design D3: the payload mirrors
 * the GraphQL type, so replay seeds without a second dialect).
 */
export type Tag = AnnotationsQuery['annotations'][number];

/**
 * The visibility rule (annotations design D5, REQ-ann.view's deferred
 * rule): a run-level tag (no channel link) renders on EVERY row of its
 * run; a channel-linked tag renders only on rows whose channel set
 * includes that channel, and the per-channel visibility toggle hides a
 * channel's linked tags on that row (the toggle means "this channel is
 * not on screen"; its annotations go with it). The input tags are
 * already the row's run's set (run-scoped); snapshot replay applies the
 * same rule to the frozen set — one code path.
 */
export function visibleTagsForRow(
  tags: Tag[],
  rowChannelIds: readonly string[],
  hiddenChannelIds: readonly string[],
): Tag[] {
  if (tags.length === 0) return tags;
  const inRow = new Set(rowChannelIds);
  const hidden = new Set(hiddenChannelIds);
  return tags.filter((tag) => {
    if (tag.channelId === null) return true;
    return inRow.has(tag.channelId) && !hidden.has(tag.channelId);
  });
}

/** A point marker's slot: the tag and its x position in plot pixels. */
export interface MarkerSlot {
  id: string;
  x: number;
}

/** One rendered marker group: a single tag, or a cluster of them. */
export interface MarkerCluster {
  ids: string[];
  /** The group's anchor x (the mean of its slots) — where the marker draws. */
  x: number;
}

/**
 * The dense-anchor clustering (the PDR's fifth decision): overlapping
 * point markers collapse into ONE count badge, and the list stays
 * authoritative — stacked offsets would imply a precision the anchor
 * times may not carry. Single-linkage chaining: a slot joins the running
 * group while it sits within `thresholdPx` of the group's last slot, so
 * a tight pile chains into one badge however many tags it holds.
 */
export function clusterMarkers(
  slots: MarkerSlot[],
  thresholdPx: number,
): MarkerCluster[] {
  if (slots.length === 0) return [];
  const sorted = [...slots].sort((a, b) => a.x - b.x);
  const clusters: MarkerCluster[] = [];
  let group: MarkerSlot[] = [sorted[0]];
  const flush = () => {
    const sum = group.reduce((acc, s) => acc + s.x, 0);
    clusters.push({
      ids: group.map((s) => s.id),
      x: sum / group.length,
    });
  };
  for (const slot of sorted.slice(1)) {
    const last = group[group.length - 1];
    if (slot.x - last.x <= thresholdPx) {
      group.push(slot);
    } else {
      flush();
      group = [slot];
    }
  }
  flush();
  return clusters;
}

/**
 * The list's anchor stamp: the six-digit RFC3339 anchor rendered through
 * the app's shared UTC formatter (the same read the legend's cursor line
 * carries). An unparseable anchor reads an em dash — the frozen set's
 * strings are server-written, so this is defense, not a path.
 */
export function formatTagStamp(iso: string): string {
  const us = parseEpochUs(iso);
  return us === null ? '—' : formatEpochMsUtc(us / 1000);
}

/**
 * The span duration for the list (design D4: "span duration when set"):
 * a humanized elapsed time between the anchor's two ends. Sub-second
 * spans keep milliseconds (the anchors carry microsecond precision);
 * everything above coarsens to the largest two units that fit.
 */
export function formatSpanDuration(startIso: string, endIso: string): string {
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  // Branch on the ROUNDED seconds: 59.95s rounds to a full minute and must
  // carry into it, never render as "60s" (CR-ann-9).
  if (Math.round(seconds * 10) < 600) return `${trimOneDecimal(seconds)}s`;
  let minutes = Math.floor(seconds / 60);
  let restSeconds = Math.round(seconds - minutes * 60);
  // The same carry one level up: a rounding bump to 60 remainder seconds
  // promotes the minute (3599.95s is 1h 0m, not "60m 0s").
  if (restSeconds === 60) {
    minutes += 1;
    restSeconds = 0;
  }
  if (minutes < 60) return `${minutes}m ${restSeconds}s`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes - hours * 60;
  return `${hours}h ${restMinutes}m`;
}

function trimOneDecimal(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
