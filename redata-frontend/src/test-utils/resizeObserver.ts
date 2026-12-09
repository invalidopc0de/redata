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
 * read dygraphs' zero-arg resize() draws to) and fires the latest observer's
 * callback inside act(), exactly as a browser resize would. The act() wrap
 * (review CR-2-1) flushes the resulting React update before assertions run,
 * so a regression that puts width into the graph-creation effect's deps
 * deterministically recreates the graph — the constraint this idiom guards
 * has round-6 defect history in this codebase.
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
  disconnect(): void {}
}

const observers: RecordingResizeObserver[] = [];

export interface DrivableResizeObserver {
  /** Resize the latest container to `width` CSS px and fire the observer. */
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
    const observer = observers[observers.length - 1];
    act(() => {
      observer.callback([], observer);
    });
  };

  return { resizeTo, observers };
}
