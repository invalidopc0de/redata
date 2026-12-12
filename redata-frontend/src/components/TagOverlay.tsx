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
import { offenseSpanKey, type OffenseSpanView } from '@/api/offenses';
import { Y_AXIS_WIDTH } from './TimeseriesPlot';

/**
 * The cluster threshold (the PDR's fifth decision): point markers whose
 * slots sit within this many pixels chain into one count badge — the
 * densest anchors collapse, the list stays authoritative.
 */
const CLUSTER_THRESHOLD_PX = 10;

/**
 * The gesture's drag threshold: a press that moves past it is a span
 * drag, a press that stays is a point click (the same 4px family as the
 * tree's and the stack's reorder gestures). It also gates the popover:
 * a click that moved past it was a drag, not a selection.
 */
const DRAG_THRESHOLD_PX = 4;

/** The point marker's hit radius (px) for the popover's click
 *  resolution: the marker paints 12px wide, centered on its slot. */
const MARKER_HIT_PX = 6;

interface TagOverlayProps {
  /** The row's channels — the visibility rule's subject and the
   *  placement form's picker source. */
  channels: PlotChannel[];
  /** The row's run's tags (live, or the snapshot's frozen set). */
  tags: Tag[];
  /**
   * The run's review offenses (amendment A3): merged spans rendered as
   * shaded vertical bands through the SAME annotation band path as tag
   * spans, but a distinct layer source — tagMode's placement gestures and
   * the tag clicks never touch them (the inspector's Offenses section owns
   * their show/hide and clearing). Pre-filtered by the caller to this row's
   * channels and the session's cleared/toggle state; this only positions
   * and paints them.
   */
  offenseBands?: readonly OffenseSpanView[];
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
 * (never per-pixel DOM), riding the row's x-scale like the traces.
 *
 * The overlay's decorations are GESTURE-TRANSPARENT and never hold
 * focus (Mark's round-2 rule): markers, bands, and badges are
 * non-focusable role=img elements, pointer-events-none at all times —
 * the plot's gesture family (uPlot's native cursor drag-zoom and
 * Cmd+drag zoom-to-range, the middle-button pan, the wheel) lives on the
 * plot's own container/canvas, a sibling subtree of this overlay, so a
 * press landing on a decoration would die there instead of reaching
 * them. The one interaction that remains is a click without movement
 * opening the tag's popover (and selecting it in the list): resolved by
 * the document-level click below, which the canvas-side click bubbles
 * up through. In tag mode the layer itself is the placement surface (the
 * mode's gestures, off-mode the layer is inert).
 */
export function TagOverlay({
  channels,
  tags,
  offenseBands,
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

  // The span bands' geometry — the render and the click's hit-test read
  // the same clamped rectangles: a band clamps to the window (a span
  // straddling the edge draws from the edge); zero-width spans collapse
  // to list-only.
  const spans = useMemo(() => {
    if (!hasGeometry) return [];
    return visible
      .filter((t): t is Tag & { end: string } => t.end !== null)
      .flatMap((tag) => {
        const startUs = parseEpochUs(tag.start);
        const endUs = parseEpochUs(tag.end);
        if (startUs === null || endUs === null) return [];
        const left = Math.max(xOf(startUs / 1000), 0);
        const right = Math.min(xOf(endUs / 1000), width);
        if (right <= left && right - left < 1) return [];
        return [{ tag, left, right }];
      });
  }, [visible, hasGeometry, xOf, width]);

  // The offense bands' geometry (amendment A3) — the same clamped-rectangle
  // idiom as the tag spans: a real span clamps to the window (a span
  // straddling the edge draws from the edge); a lone point (to null) and a
  // merged group at one instant (to == from) collapse to a tick at the
  // instant. The bands ride the layer's measured width exactly like the tag
  // spans do — the layer mounts whenever the lens exists, so an offense set
  // arriving after the window re-renders against the width already measured
  // (the 724d0f2 lesson: never gate the layer on the content it would hold).
  const offenseBandsGeometry = useMemo(() => {
    if (!hasGeometry || offenseBands === undefined) return [];
    const out: (
      | { band: OffenseSpanView; kind: 'band'; left: number; right: number }
      | { band: OffenseSpanView; kind: 'tick'; x: number }
    )[] = [];
    for (const band of offenseBands) {
      const startUs = parseEpochUs(band.from);
      if (startUs === null) continue;
      const endUs = band.to === null ? null : parseEpochUs(band.to);
      if (endUs !== null && endUs > startUs) {
        const left = Math.max(xOf(startUs / 1000), 0);
        const right = Math.min(xOf(endUs / 1000), width);
        if (right <= left && right - left < 1) continue;
        out.push({ band, kind: 'band', left, right });
      } else {
        const x = xOf(startUs / 1000);
        if (x < -1 || x > width + 1) continue;
        out.push({ band, kind: 'tick', x });
      }
    }
    return out;
  }, [offenseBands, hasGeometry, xOf, width]);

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

  // The click's resolution — two paths, one answer. The TARGET path:
  // the event's target IS a decoration (jsdom's synthetic clicks target
  // elements directly; pointer-events is inert without the stylesheet,
  // so the unit pins drive the markers this way). The GEOMETRY path:
  // the real-browser truth — the decorations are pointer-events-none,
  // so a press lands on the plot's canvas beneath them and the click
  // resolves by POSITION: a single-slot marker within the hit radius,
  // or a band's span. Cluster badges resolve to nothing (the list is
  // where a pile lives).
  const resolveClick = useCallback(
    (event: MouseEvent): { tag: Tag; x: number } | null => {
      const layer = layerRef.current;
      if (!layer) return null;
      if (event.target instanceof Element) {
        const id = event.target
          .closest('[data-tag-id]')
          ?.getAttribute('data-tag-id');
        const tag = id ? tagById.get(id) : undefined;
        if (tag) {
          if (tag.end !== null) {
            const span = spans.find((s) => s.tag.id === tag.id);
            if (span) return { tag, x: (span.left + span.right) / 2 };
          }
          const cluster = clusters.find((c) => c.ids.includes(tag.id));
          return { tag, x: cluster ? cluster.x : 0 };
        }
      }
      const rect = layer.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (y < 0 || y > rect.height) return null;
      for (const cluster of clusters) {
        if (cluster.ids.length > 1) continue; // a badge is list-only
        const tag = tagById.get(cluster.ids[0]);
        if (tag && Math.abs(cluster.x - x) <= MARKER_HIT_PX) {
          return { tag, x: cluster.x };
        }
      }
      for (const span of spans) {
        if (x >= span.left && x <= span.right) {
          return { tag: span.tag, x: (span.left + span.right) / 2 };
        }
      }
      return null;
    },
    [clusters, spans, tagById],
  );

  // The round-2 rule's one surviving interaction: OFF-mode, a click
  // without movement on a marker selects the tag and opens its popover.
  // The decorations take no pointer events (the plot's gesture family —
  // drag-zoom, Cmd+drag, middle-drag pan, wheel — lives on the plot's
  // own container, a sibling subtree), so the resolution listens here:
  // the canvas-side click bubbles up through the document. The movement
  // gate separates a selection (a press that stayed) from a drag (a
  // press that moved past the threshold — a zoom or pan, not this).
  useEffect(() => {
    if (tagMode) return;
    let down: { x: number; y: number } | null = null;
    const onPointerDown = (event: PointerEvent) => {
      down = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    };
    const onClick = (event: MouseEvent) => {
      const start = down;
      down = null;
      if (!start) return;
      if (
        Math.abs(event.clientX - start.x) > DRAG_THRESHOLD_PX ||
        Math.abs(event.clientY - start.y) > DRAG_THRESHOLD_PX
      ) {
        return;
      }
      // The popover's own surface handles its clicks (Edit/Delete).
      if (popoverRef.current?.contains(event.target as Node)) return;
      const hit = resolveClick(event);
      if (!hit) return;
      onSelectTag(hit.tag);
      setPopover((prev) =>
        prev?.tag.id === hit.tag.id ? null : { tag: hit.tag, x: hit.x },
      );
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('click', onClick);
    };
  }, [tagMode, resolveClick, onSelectTag]);

  // The rule's landing point: focus rides INTO the popover when it
  // opens — never onto the overlay's decorations (they hold no focus
  // at all). The card takes focus; Tab from there walks its buttons.
  useEffect(() => {
    if (popover !== null) popoverRef.current?.focus();
  }, [popover]);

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
            the edge). Decorations: non-focusable, pointer-events-none —
            the click that opens a band's popover resolves at the
            document, by geometry. */}
        {spans.map(({ tag, left, right }) => {
          const selected = tag.id === selectedTagId;
          return (
            <div
              key={tag.id}
              role="img"
              data-tag-id={tag.id}
              data-tag-name={tag.name}
              aria-label={`Tag ${tag.name}, span from ${formatTagStamp(
                tag.start,
              )} to ${formatTagStamp(tag.end)}`}
              className={`absolute inset-y-0 border-x${
                selected
                  ? ' border-primary bg-primary/30'
                  : ' border-primary/40 bg-primary/15'
              }`}
              style={{
                left: `${left}px`,
                width: `${Math.max(right - left, 1)}px`,
              }}
            />
          );
        })}
        {/* The offense bands (amendment A3): shaded vertical bands at the
            anchor times, through the same band idiom as the tag spans above
            but a distinct layer source — decorative (aria-hidden), never
            focusable, and untouched by tagMode (the inspector's Offenses
            section owns their show/hide and clearing, and is the
            authoritative surface for them). */}
        {offenseBandsGeometry.map((geo) => {
          const key = offenseSpanKey(geo.band);
          if (geo.kind === 'band') {
            return (
              <div
                key={key}
                data-offense-band=""
                data-offense-channel={geo.band.channel}
                aria-hidden="true"
                className="absolute inset-y-0 border-x border-destructive/50 bg-destructive/15"
                style={{
                  left: `${geo.left}px`,
                  width: `${Math.max(geo.right - geo.left, 1)}px`,
                }}
              />
            );
          }
          return (
            <div
              key={key}
              data-offense-band=""
              data-offense-channel={geo.band.channel}
              aria-hidden="true"
              className="absolute inset-y-0 w-px bg-destructive/70"
              style={{ left: `${geo.x}px` }}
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
            <div
              key={tag.id}
              role="img"
              data-tag-id={tag.id}
              data-tag-name={tag.name}
              aria-label={`Tag ${tag.name} at ${formatTagStamp(tag.start)}`}
              className="absolute inset-y-0 w-3 -translate-x-1/2"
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
            </div>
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
          role="dialog"
          aria-label={`Tag ${popover.tag.name}`}
          tabIndex={-1}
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
