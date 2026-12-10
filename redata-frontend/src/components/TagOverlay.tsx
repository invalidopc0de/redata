import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlagIcon, PencilSimpleIcon, TrashIcon } from '@phosphor-icons/react';
import { parseEpochUs, type PlotChannel } from '@/api/timeseries';
import {
  clusterMarkers,
  formatSpanDuration,
  formatTagStamp,
  visibleTagsForRow,
  type Tag,
} from '@/api/tags';
import { Y_AXIS_WIDTH } from './TimeseriesPlot';

/**
 * The cluster threshold (the PDR's fifth decision): point markers whose
 * slots sit within this many pixels chain into one count badge — the
 * densest anchors collapse, the list stays authoritative.
 */
const CLUSTER_THRESHOLD_PX = 10;

/** The gesture's drag threshold: a press that moves past it is a span
 *  drag, a press that stays is a point click (the same 4px family as the
 *  tree's and the stack's reorder gestures). */
const DRAG_THRESHOLD_PX = 4;

interface TagOverlayProps {
  /** The row's channels — the visibility rule's subject and the
   *  placement form's picker source. */
  channels: PlotChannel[];
  /** The row's run's tags (live, or the snapshot's frozen set). */
  tags: Tag[];
  /**
   * The row's current x window (epoch ms) — the shared lens the axis
   * strip speaks. Marker positions are a pure function of it (design
   * D4: "position computed per render from the lens window; no per-pixel
   * DOM"), so the markers move with the lens like the traces — at the
   * same cadence the axis strip re-renders (the settle).
   */
  window: [number, number] | null;
  /** The row's collapsed channels — D5: a hidden channel's linked tags
   *  hide with it. */
  hiddenChannelIds: string[];
  /** Tag placement mode (the row toolbar's toggle). While on, a click
   *  places a point and a drag places a span; off-mode gestures are
   *  untouched (the overlay stops capturing). */
  tagMode: boolean;
  /** Snapshot replay: the frozen set renders, but placement and
   *  management stay off (a tag created in a replay session would violate
   *  REQ-ann.snapshot's freeze — changes after capture do not appear). */
  frozen: boolean;
  selectedTagId: string | null;
  onSelectTag: (tag: Tag) => void;
  onPlace: (anchor: { startMs: number; endMs: number | null }) => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
}

/**
 * The row's tag markers (annotations design D4/D5): a point is a tick +
 * small flag at the anchor time, a span a translucent band across the
 * row's plot height — both DOM elements positioned from the lens window
 * (never per-pixel DOM), riding the row's x-scale like the traces. The
 * overlay is the row's plot-area sibling of the chart: it captures
 * gestures only while tag mode is on (the mode is a MODE, not a
 * modifier — the shipped drag-zoom family stays untouched off-mode), and
 * its markers stay clickable off-mode (click selects: the list scrolls
 * and a popover offers Edit/Delete).
 */
export function TagOverlay({
  channels,
  tags,
  window: win,
  hiddenChannelIds,
  tagMode,
  frozen,
  selectedTagId,
  onSelectTag,
  onPlace,
  onEditTag,
  onDeleteTag,
}: TagOverlayProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [popover, setPopover] = useState<{ tag: Tag; x: number } | null>(null);

  // The lens exists: markers have a time reference to position against.
  // The GEOMETRY (the layer's measured width) arrives with the layer's
  // first ResizeObserver frame — markers, clusters, and gestures wait
  // for it, but the LAYER itself renders as soon as the lens exists:
  // gating the layer on width would deadlock (the observer attaches to
  // a layer that never mounts).
  const hasWindow = win !== null && win[1] > win[0];

  // The marker layer's width (the plot area's — past the fixed y-axis
  // band): the cluster positions and the gesture's px→time conversion
  // read it. A ResizeObserver, the same mechanism the shared axis strip
  // uses for its track. The deps ride hasWindow: the layer mounts when
  // the lens appears, and the observer attaches there.
  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w === undefined) return;
      setWidth((prev) => (prev === w ? prev : w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasWindow]);

  // The lens moved: the markers ride it, so an open popover's anchor is
  // stale — close it (the list remains the durable selection surface).
  useEffect(() => {
    setPopover(null);
  }, [win]);

  // D5's visibility rule, one code path for the live set and the frozen
  // set alike (the replay applies the same rules).
  const visible = useMemo(
    () =>
      visibleTagsForRow(
        tags,
        channels.map((c) => c.id),
        hiddenChannelIds,
      ),
    [tags, channels, hiddenChannelIds],
  );

  const hasGeometry = hasWindow && width > 0;
  const [winMin, winMax] = hasWindow ? win : [0, 0];
  const winSpan = winMax - winMin;
  const xOf = useCallback(
    (tMs: number) => ((tMs - winMin) / winSpan) * width,
    [winMin, winSpan, width],
  );
  const tOf = useCallback(
    (px: number) => winMin + (px / width) * winSpan,
    [winMin, width, winSpan],
  );

  // The point markers, clustered: a single slot renders as its tick +
  // flag; a cluster renders as one count badge (the list authoritative).
  const clusters = useMemo(() => {
    if (!hasGeometry) return [];
    const slots = visible
      .filter((t) => t.end === null)
      .map((t) => {
        const us = parseEpochUs(t.start);
        return us === null ? null : { id: t.id, x: xOf(us / 1000) };
      })
      .filter((s): s is { id: string; x: number } => s !== null)
      .filter((s) => s.x >= -1 && s.x <= width + 1);
    return clusterMarkers(slots, CLUSTER_THRESHOLD_PX);
  }, [visible, hasGeometry, xOf, width]);

  const tagById = useMemo(() => {
    const map = new Map<string, Tag>();
    for (const t of visible) map.set(t.id, t);
    return map;
  }, [visible]);

  //
  // Placement gestures (tag mode on): click = point, drag = span
  //

  const gestureRef = useRef<{
    startX: number;
    startT: number;
    pointerId: number;
    dragging: boolean;
  } | null>(null);

  const showPreview = (t0: number, t1: number) => {
    const el = previewRef.current;
    if (!el) return;
    const left = Math.min(xOf(t0), xOf(t1));
    const right = Math.max(xOf(t0), xOf(t1));
    el.style.left = `${left}px`;
    el.style.width = `${Math.max(right - left, 1)}px`;
    el.style.display = 'block';
  };
  const hidePreview = () => {
    if (previewRef.current) previewRef.current.style.display = 'none';
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!tagMode || frozen || !hasGeometry || event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    gestureRef.current = {
      startX: event.clientX,
      startT: tOf(event.clientX - rect.left),
      pointerId: event.pointerId,
      dragging: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g || event.pointerId !== g.pointerId) return;
    if (!g.dragging && Math.abs(event.clientX - g.startX) > DRAG_THRESHOLD_PX) {
      g.dragging = true;
    }
    if (!g.dragging) return;
    // The preview band is a direct style write (the hairline idiom): a
    // drag preview must not churn React state per move.
    const rect = event.currentTarget.getBoundingClientRect();
    showPreview(g.startT, tOf(event.clientX - rect.left));
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g || event.pointerId !== g.pointerId) return;
    gestureRef.current = null;
    hidePreview();
    const rect = event.currentTarget.getBoundingClientRect();
    if (g.dragging) {
      const t1 = tOf(event.clientX - rect.left);
      onPlace({
        startMs: Math.min(g.startT, t1),
        endMs: Math.max(g.startT, t1),
      });
    } else {
      onPlace({ startMs: g.startT, endMs: null });
    }
  };

  const onPointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    if (gestureRef.current?.pointerId === event.pointerId) {
      gestureRef.current = null;
      hidePreview();
    }
  };

  //
  // The marker popover (click selects; the list scrolls)
  //

  const popoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (popover === null) return;
    const away = (event: PointerEvent) => {
      if (popoverRef.current?.contains(event.target as Node)) return;
      setPopover(null);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [popover]);

  const handleMarkerClick = (tag: Tag, x: number) => {
    onSelectTag(tag);
    setPopover((prev) => (prev?.tag.id === tag.id ? null : { tag, x }));
  };

  if (!hasWindow) {
    // No lens yet (an empty or loading stack): nothing to position
    // against. The capture layer stays absent — placement needs a time
    // reference.
    return null;
  }

  const capturing = tagMode && !frozen && hasGeometry;

  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      <div
        ref={layerRef}
        data-tag-layer=""
        data-tag-overlay={capturing ? 'placing' : undefined}
        onPointerDown={capturing ? onPointerDown : undefined}
        onPointerMove={capturing ? onPointerMove : undefined}
        onPointerUp={capturing ? onPointerUp : undefined}
        onPointerCancel={capturing ? onPointerCancel : undefined}
        title={
          capturing
            ? 'Tag mode: click places a point tag, drag places a span'
            : undefined
        }
        className={`absolute inset-y-0 overflow-hidden${
          capturing ? ' cursor-crosshair pointer-events-auto' : ''
        }`}
        style={{ left: Y_AXIS_WIDTH, right: 0 }}
      >
        {/* The span bands: translucent across the row's plot height,
            clamped to the window (a span straddling the edge draws from
            the edge). */}
        {visible
          .filter((t): t is Tag & { end: string } => t.end !== null)
          .map((tag) => {
            const startUs = parseEpochUs(tag.start);
            const endUs = parseEpochUs(tag.end);
            if (startUs === null || endUs === null) return null;
            const left = Math.max(xOf(startUs / 1000), 0);
            const right = Math.min(xOf(endUs / 1000), width);
            // Zero-width spans collapse here (list-only); out-of-window spans clamp away too.
            if (right <= left && right - left < 1) return null;
            const selected = tag.id === selectedTagId;
            return (
              <button
                key={tag.id}
                type="button"
                data-tag-id={tag.id}
                data-tag-name={tag.name}
                aria-label={`Tag ${tag.name}, span from ${formatTagStamp(
                  tag.start,
                )} to ${formatTagStamp(tag.end)}`}
                aria-pressed={selected}
                onClick={() => handleMarkerClick(tag, (left + right) / 2)}
                className={`pointer-events-auto absolute inset-y-0 border-x transition-colors${
                  selected
                    ? ' border-primary bg-primary/30'
                    : ' border-primary/40 bg-primary/15 hover:bg-primary/25'
                }`}
                style={{
                  left: `${left}px`,
                  width: `${Math.max(right - left, 1)}px`,
                }}
              />
            );
          })}
        {/* The point markers: one tick + flag per cluster slot; a
            cluster renders as its count badge (role=img — the badge
            states the pile, the list is where the tags live). */}
        {clusters.map((cluster) => {
          if (cluster.ids.length > 1) {
            return (
              <span
                key={cluster.ids.join(',')}
                role="img"
                aria-label={`${cluster.ids.length} tags at this position — see the tags list`}
                data-tag-cluster={cluster.ids.length}
                className="absolute top-1 grid size-4 -translate-x-1/2 place-items-center rounded-full bg-primary text-[0.5625rem] font-semibold text-primary-foreground"
                style={{ left: `${cluster.x}px` }}
              >
                {cluster.ids.length}
              </span>
            );
          }
          const tag = tagById.get(cluster.ids[0]);
          if (!tag) return null;
          const selected = tag.id === selectedTagId;
          return (
            <button
              key={tag.id}
              type="button"
              data-tag-id={tag.id}
              data-tag-name={tag.name}
              aria-label={`Tag ${tag.name} at ${formatTagStamp(tag.start)}`}
              aria-pressed={selected}
              onClick={() => handleMarkerClick(tag, cluster.x)}
              className="pointer-events-auto absolute inset-y-0 w-3 -translate-x-1/2"
              style={{ left: `${cluster.x}px` }}
            >
              {/* The tick: the anchor's hairline down the plot height. */}
              <span
                aria-hidden="true"
                className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2${
                  selected ? ' bg-primary' : ' bg-primary/50'
                }`}
              />
              {/* The flag: the anchor's readable mark at the top. */}
              <FlagIcon
                aria-hidden="true"
                weight={selected ? 'fill' : 'regular'}
                className={`absolute top-0.5 left-1/2 size-3 -translate-x-1/2${
                  selected ? ' text-primary' : ' text-primary/80'
                }`}
              />
            </button>
          );
        })}
        {/* The drag preview band: a direct-style-write sibling of the
            rendered spans (never React state per move). */}
        <div
          ref={previewRef}
          aria-hidden="true"
          className="absolute inset-y-0 hidden border-x border-primary/60 bg-primary/20"
          style={{ left: 0, width: 0 }}
        />
      </div>
      {/* The popover: a sibling of the marker layer (the layer clips its
          markers; the popover must not clip). Positioned at the marker's
          x, flipped inward near the layer's right edge. The overlay root
          is pointer-events-none and the property inherits, so the card
          re-enables it — without this the Edit/Delete buttons never
          receive a click. */}
      {popover && (
        <div
          ref={popoverRef}
          data-tag-popover={popover.tag.id}
          className="pointer-events-auto absolute top-6 z-20 w-52 rounded-md border bg-popover p-2 text-xs shadow-md"
          style={{
            // The popover's x rides the MARKER's (layer-relative); the
            // popover is positioned against the plot area (the layer
            // begins at the y-axis band), so the band's width joins the
            // offset — and the card clamps inward at both edges (w-52 =
            // 208px, centered on the marker, 4px minimum margin).
            left: `${Math.min(
              Math.max(Y_AXIS_WIDTH + popover.x - 104, 4),
              Math.max(Y_AXIS_WIDTH + width - 212, 4),
            )}px`,
          }}
        >
          <p className="font-medium">{popover.tag.name}</p>
          <p className="mt-0.5 text-muted-foreground">
            {popover.tag.end === null
              ? formatTagStamp(popover.tag.start)
              : `${formatTagStamp(popover.tag.start)} – ${formatTagStamp(
                  popover.tag.end,
                )} (${formatSpanDuration(popover.tag.start, popover.tag.end)})`}
          </p>
          {popover.tag.metadata.length > 0 && (
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
              {popover.tag.metadata.map((kv, i) => (
                <div key={i} className="contents">
                  <dt className="text-muted-foreground">{kv.key}</dt>
                  <dd className="truncate">{kv.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {!frozen && (
            <div className="mt-2 flex gap-1">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 hover:bg-accent"
                onClick={() => {
                  const tag = popover.tag;
                  setPopover(null);
                  onEditTag(tag);
                }}
              >
                <PencilSimpleIcon aria-hidden="true" className="size-3" />
                Edit
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-destructive hover:bg-accent"
                onClick={() => {
                  const tag = popover.tag;
                  setPopover(null);
                  onDeleteTag(tag);
                }}
              >
                <TrashIcon aria-hidden="true" className="size-3" />
                Delete
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
