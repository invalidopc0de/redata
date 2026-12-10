import { act } from 'react';

/**
 * Drivable ResizeObserver idiom (plot-resolution D1 tests) — shared by the
 * TimeseriesPlot and Explore suites (review CR-2-3: one authoritative
 * representation, hardened once).
 *
 * setupTests' ResizeObserver is a no-op stub, and the plot's width reporting
 * rides a REAL observer callback — so the suites replace the global with a
 * recording stub and DRIVE it: `resizeTo` defines clientWidth on the
 * suite's latest container (supplied by the caller's provider — the same
 * read uPlot's setSize() redraws to) and fires EVERY recorded observer's
 * callback inside act(), exactly as a browser resize would (a window-wide
 * resize reaches every observing target — the row stack holds one plot
 * observer per row plus the shared axis's). The act() wrap (review CR-2-1)
 * flushes the resulting React update before assertions run, so a regression
 * that puts width into the graph-creation effect's deps deterministically
 * recreates the graph — the constraint this idiom guards has round-6 defect
 * history in this codebase. `disconnect()` removes the instance, so a
 * recreated plot's retired observer stops receiving resizes.
 *
 * Without a resize the width stays unmeasured and live queries fall back to
 * DEFAULT_BUCKETS — the pre-measurement behavior the suites pin separately.
 *
 * The instances array is module-scoped: vitest isolates the module registry
 * per test file, so each suite drives its own recording stub, and
 * `installDrivableResizeObserver` resets it at install. The constructor
 * takes ONLY the callback — the component constructs
 * `new ResizeObserver(callback)`.
 */
class RecordingResizeObserver {
  readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    observers.push(this);
  }

  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    const i = observers.indexOf(this);
    if (i >= 0) observers.splice(i, 1);
  }
}

const observers: RecordingResizeObserver[] = [];

export interface DrivableResizeObserver {
  /** Resize the latest container to `width` CSS px and fire the observers. */
  resizeTo: (width: number) => void;
  /** Recorded instances — suites clear it per test (`observers.length = 0`). */
  observers: RecordingResizeObserver[];
}

/**
 * Install the recording stub as the global ResizeObserver. `latestContainer`
 * is read lazily at each resize, so the suites' mock containers can populate
 * during render before any resize fires.
 */
export function installDrivableResizeObserver(
  latestContainer: () => object,
): DrivableResizeObserver {
  observers.length = 0;
  globalThis.ResizeObserver =
    RecordingResizeObserver as unknown as typeof globalThis.ResizeObserver;

  const resizeTo = (width: number) => {
    const container = latestContainer();
    Object.defineProperty(container, 'clientWidth', {
      configurable: true,
      value: width,
    });
    // A window-wide resize reaches every observing target — the row stack
    // holds one plot observer per row plus the shared axis's — so the
    // drive fires them all; each callback reads its own target's width.
    act(() => {
      for (const observer of observers) {
        observer.callback([], observer);
      }
    });
  };

  return { resizeTo, observers };
}
