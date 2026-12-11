import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TagOverlay } from './TagOverlay';
import type { PlotChannel } from '@/api/timeseries';
import type { Tag } from '@/api/tags';
import type { OffenseSpanView } from '@/api/offenses';

// The overlay's rendering and gesture contracts (annotations design D4/D5):
// markers and bands position from the lens window (the geometry rides a
// ResizeObserver frame), dense anchors collapse into one count badge, the
// popover offers the management surface off-mode, and the visibility rule
// hides a hidden channel's linked tags. The round-2 rule rides here too:
// the decorations never capture gestures or focus — transparent to the
// pointer, out of the tab order — and the one surviving interaction is a
// click without movement opening the popover (focus lands inside it).

const LAYER_WIDTH = 600;

// TagOverlay reads entries[0].contentRect.width — the shared drivable stub
// fires EMPTY entries, so this suite installs its own: observe() fires the
// callback once with the layer's width (the browser's first frame), and the
// render's act() flushes the resulting width.
class WidthResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(): void {
    this.callback(
      [
        {
          contentRect: { width: LAYER_WIDTH },
        } as unknown as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }

  unobserve(): void {}

  disconnect(): void {}
}

const CHANNEL: PlotChannel = {
  id: 'ch-1',
  name: 'thrust',
  unit: 'lbf',
  sourceColumn: 'thrust [lbf]',
  rowCount: 600,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:01:39Z',
  runId: 'run-1',
  runName: 'Static Fire #7',
};

// A 100-second window: the fractions land on binary-exact pixels (a point
// at 50s draws at 300px of the 600px layer), so the position pins are exact.
const WIN: [number, number] = [
  Date.parse('2026-12-01T00:00:00Z'),
  Date.parse('2026-12-01T00:01:40Z'),
];

const tag = (over: Partial<Tag> & Pick<Tag, 'id'>): Tag => ({
  runId: 'run-1',
  channelId: null,
  start: '2026-12-01T00:00:50.000000Z',
  end: null,
  name: 'tag',
  metadata: [],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

// A merged offense span (amendment A3): channel + from are the identity,
// to null marks a lone point (a tick), to > from a band.
const band = (
  over: Partial<OffenseSpanView> & Pick<OffenseSpanView, 'channel' | 'from'>,
): OffenseSpanView => ({
  to: null,
  count: 1,
  reviewId: 'r1',
  reviewName: 'rev',
  verification: 'v',
  checkName: 'c',
  params: '{}',
  runId: 'run-1',
  ...over,
});

function harness(
  over: {
    tags?: Tag[];
    offenseBands?: readonly OffenseSpanView[];
    hiddenChannelIds?: string[];
    tagMode?: boolean;
    frozen?: boolean;
    window?: [number, number] | null;
    onSelectTag?: ReturnType<typeof vi.fn>;
    onPlace?: ReturnType<typeof vi.fn>;
    onEditTag?: ReturnType<typeof vi.fn>;
    onDeleteTag?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const onSelectTag = over.onSelectTag ?? vi.fn();
  const onPlace = over.onPlace ?? vi.fn();
  const onEditTag = over.onEditTag ?? vi.fn();
  const onDeleteTag = over.onDeleteTag ?? vi.fn();
  render(
    <TagOverlay
      channels={[CHANNEL]}
      tags={over.tags ?? []}
      offenseBands={over.offenseBands}
      window={over.window === undefined ? WIN : over.window}
      hiddenChannelIds={over.hiddenChannelIds ?? []}
      tagMode={over.tagMode ?? false}
      frozen={over.frozen ?? false}
      selectedTagId={null}
      onSelectTag={onSelectTag}
      onPlace={onPlace}
      onEditTag={onEditTag}
      onDeleteTag={onDeleteTag}
    />,
  );
  return { onSelectTag, onPlace, onEditTag, onDeleteTag };
}

beforeEach(() => {
  globalThis.ResizeObserver =
    WidthResizeObserver as unknown as typeof ResizeObserver;
});

describe('TagOverlay (markers)', () => {
  it('renders a point marker at the anchor time', () => {
    harness({ tags: [tag({ id: 't1', name: 'max Q' })] });
    const marker = screen.getByRole('img', { name: /^Tag max Q at / });
    expect(marker).toHaveAttribute('data-tag-name', 'max Q');
    expect(marker).toHaveStyle({ left: '300px' });
  });

  it('renders a span band across the plot height', () => {
    harness({
      tags: [
        tag({
          id: 't1',
          name: 'window',
          start: '2026-12-01T00:00:25.000000Z',
          end: '2026-12-01T00:01:15.000000Z',
        }),
      ],
    });
    const band = screen.getByRole('img', {
      name: /^Tag window, span from .+ to .+$/,
    });
    expect(band).toHaveAttribute('data-tag-name', 'window');
    expect(band).toHaveStyle({ left: '150px', width: '300px' });
  });

  it('collapses near-coincident points into one count badge', () => {
    harness({
      tags: [
        tag({ id: 't1', name: 'a', start: '2026-12-01T00:00:50.000000Z' }),
        tag({ id: 't2', name: 'b', start: '2026-12-01T00:00:51.000000Z' }),
      ],
    });
    // The two slots sit 6px apart — inside the 10px chain threshold: one
    // badge, and no single markers (the list stays authoritative).
    expect(
      screen.getByRole('img', { name: /2 tags at this position/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /^Tag a at / })).toBeNull();
    expect(screen.queryByRole('img', { name: /^Tag b at / })).toBeNull();
  });

  it('renders nothing without a lens', () => {
    harness({ tags: [tag({ id: 't1', name: 'max Q' })], window: null });
    expect(document.querySelector('[data-tag-layer]')).toBeNull();
  });
});

// Amendment A3: the offense bands ride the same annotation band path as the
// tag spans — positioned from the lens, clipped to the window — but as a
// distinct, decorative layer source (aria-hidden, never in the img tree,
// untouched by tagMode).
describe('TagOverlay (offense bands)', () => {
  it('renders a span band at the anchor times', () => {
    harness({
      offenseBands: [
        band({
          channel: 'thrust',
          from: '2026-12-01T00:00:25.000000Z',
          to: '2026-12-01T00:01:15.000000Z',
        }),
      ],
    });
    const marks = document.querySelectorAll('[data-offense-band]');
    expect(marks).toHaveLength(1);
    const el = marks[0] as HTMLElement;
    expect(el).toHaveAttribute('data-offense-channel', 'thrust');
    expect(el).toHaveStyle({ left: '150px', width: '300px' });
  });

  it('renders a lone point as a tick at its instant', () => {
    harness({
      offenseBands: [
        band({ channel: 'thrust', from: '2026-12-01T00:00:50.000000Z' }),
      ],
    });
    const marks = document.querySelectorAll('[data-offense-band]');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveStyle({ left: '300px' });
  });

  it('keeps the bands decorative — aria-hidden, out of the img tree', () => {
    harness({
      offenseBands: [
        band({ channel: 'thrust', from: '2026-12-01T00:00:50.000000Z' }),
      ],
    });
    // No tags here, so the only decorations are the offense bands — and
    // they are aria-hidden, leaving the accessible img tree empty.
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    for (const el of document.querySelectorAll('[data-offense-band]')) {
      expect(el).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('is untouched by tag mode (a distinct layer source)', () => {
    harness({
      offenseBands: [
        band({ channel: 'thrust', from: '2026-12-01T00:00:50.000000Z' }),
      ],
      tagMode: true,
    });
    // The band still renders; tag mode captures the layer for placement but
    // does not alter or hide the offense bands.
    expect(document.querySelectorAll('[data-offense-band]')).toHaveLength(1);
    expect(document.querySelector('[data-tag-layer]')).toHaveAttribute(
      'data-tag-overlay',
      'placing',
    );
  });

  it('renders nothing without a lens', () => {
    harness({
      offenseBands: [
        band({ channel: 'thrust', from: '2026-12-01T00:00:50.000000Z' }),
      ],
      window: null,
    });
    expect(document.querySelector('[data-tag-layer]')).toBeNull();
    expect(document.querySelectorAll('[data-offense-band]')).toHaveLength(0);
  });
});

describe('TagOverlay (visibility rule, D5)', () => {
  it("hides a hidden channel's linked tags, but not the run-level ones", () => {
    harness({
      tags: [
        tag({ id: 't-linked', name: 'linked', channelId: 'ch-1' }),
        tag({ id: 't-run', name: 'runlevel' }),
      ],
      hiddenChannelIds: ['ch-1'],
    });
    expect(
      screen.queryByRole('img', { name: /^Tag linked at / }),
    ).toBeNull();
    expect(
      screen.getByRole('img', { name: /^Tag runlevel at / }),
    ).toBeTruthy();
  });
});

describe('TagOverlay (the marker popover)', () => {
  it('an off-mode marker click selects and opens the popover — never places', async () => {
    const clicked = tag({
      id: 't1',
      name: 'max Q',
      metadata: [{ key: 'phase', value: 'climb' }],
    });
    const { onSelectTag, onPlace } = harness({ tags: [clicked] });

    await userEvent.click(
      screen.getByRole('img', { name: /^Tag max Q at / }),
    );

    expect(onSelectTag).toHaveBeenCalledWith(clicked);
    // The gesture handlers stay detached off-mode: a marker click is a
    // selection, never a placement.
    expect(onPlace).not.toHaveBeenCalled();
    const popover = document.querySelector('[data-tag-popover]');
    expect(popover).not.toBeNull();
    expect(popover).toHaveTextContent('max Q');
    expect(popover).toHaveTextContent('phase');
    expect(popover).toHaveTextContent('climb');
  });

  it('the popover Edit and Delete hand the clicked tag to their callbacks', async () => {
    const clicked = tag({ id: 't1', name: 'max Q' });
    const { onEditTag, onDeleteTag } = harness({ tags: [clicked] });
    const marker = screen.getByRole('img', { name: /^Tag max Q at / });

    await userEvent.click(marker);
    await userEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    expect(onEditTag).toHaveBeenCalledWith(clicked);
    // The popover closed with the edit; reopen it for the delete path.
    expect(document.querySelector('[data-tag-popover]')).toBeNull();
    await userEvent.click(marker);
    await userEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
    expect(onDeleteTag).toHaveBeenCalledWith(clicked);
  });

  it('a frozen session popover carries no management buttons', async () => {
    harness({ tags: [tag({ id: 't1', name: 'max Q' })], frozen: true });

    await userEvent.click(
      screen.getByRole('img', { name: /^Tag max Q at / }),
    );

    expect(document.querySelector('[data-tag-popover]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete$/ })).toBeNull();
  });

  it('keeps the decorations out of the tab order and off the pointer', () => {
    harness({
      tags: [
        tag({ id: 't1', name: 'max Q' }),
        tag({
          id: 't2',
          name: 'window',
          start: '2026-12-01T00:00:25.000000Z',
          end: '2026-12-01T00:01:15.000000Z',
        }),
      ],
    });
    // The decorations render as non-focusable role=img — never buttons,
    // never tabbable: the tab order skips the overlay entirely.
    const decorations = screen.getAllByRole('img', { name: /^Tag / });
    expect(decorations.length).toBe(2);
    for (const el of decorations) {
      expect(el.tagName).not.toBe('BUTTON');
      expect(el).not.toHaveAttribute('tabindex');
      // The pointer passes through them: no decoration re-enables
      // pointer events (the class is jsdom's only visible signal —
      // computed pointer-events is inert without the stylesheet).
      expect(el.className).not.toContain('pointer-events-auto');
    }
    // With the popover shut, the overlay renders no buttons at all.
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('a click without movement opens the popover; a moved press does not', () => {
    const clicked = tag({ id: 't1', name: 'max Q' });
    const { onSelectTag } = harness({ tags: [clicked] });
    const marker = screen.getByRole('img', { name: /^Tag max Q at / });

    // A press that stays: the selection and the popover.
    fireEvent.pointerDown(marker, { clientX: 100, clientY: 100 });
    fireEvent.click(marker, { clientX: 100, clientY: 100 });
    expect(onSelectTag).toHaveBeenCalledWith(clicked);
    expect(document.querySelector('[data-tag-popover]')).not.toBeNull();

    // The away listener owns the close path: a press elsewhere shuts
    // it (and records a new press origin).
    fireEvent.pointerDown(document.body, { clientX: 0, clientY: 0 });
    expect(document.querySelector('[data-tag-popover]')).toBeNull();

    // The same press moved past the threshold: a drag (a zoom or a
    // pan), not a selection — the popover stays shut.
    fireEvent.pointerDown(marker, { clientX: 100, clientY: 100 });
    fireEvent.click(marker, { clientX: 160, clientY: 100 });
    expect(document.querySelector('[data-tag-popover]')).toBeNull();
  });

  it('focus rides into the popover when it opens', async () => {
    harness({ tags: [tag({ id: 't1', name: 'max Q' })] });

    await userEvent.click(
      screen.getByRole('img', { name: /^Tag max Q at / }),
    );

    const popover = document.querySelector('[data-tag-popover]');
    expect(popover).not.toBeNull();
    expect(popover).toHaveFocus();
  });
});

describe('TagOverlay (the placement mode gate)', () => {
  it('tag mode turns the layer into the capture surface', () => {
    harness({ tagMode: true });
    expect(document.querySelector('[data-tag-layer]')).toHaveAttribute(
      'data-tag-overlay',
      'placing',
    );
  });

  it('off mode leaves the layer inert', () => {
    harness();
    expect(document.querySelector('[data-tag-layer]')).not.toHaveAttribute(
      'data-tag-overlay',
    );
  });
});
