import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { TelemetrySection } from './TelemetrySection';

// urql's useQuery is the component's only data source: mock it to drive
// state transitions (in-flight → transient error → settled) and count
// refetches. (The channels query is gone — the "Ingested channels" table
// was removed in the stream-hierarchy slice; Explore is the channel
// browser.)
const mocks = vi.hoisted(() => ({
  jobsRefetch: vi.fn(),
  jobsState: null as unknown,
}));

vi.mock('urql', () => ({
  useQuery: () => [mocks.jobsState, mocks.jobsRefetch],
}));

vi.mock('@/api/operations', () => ({
  ingestJobsQuery: { kind: 'jobs' },
}));

const job = (
  status: string,
  filename = 'chunk-0001.parquet',
): {
  id: string;
  runId: string;
  filename: string;
  sizeBytes: number;
  status: string;
  error: string | null;
  channelCount: number | null;
  timeColumn: string | null;
} => ({
  id: `j-${status}-${filename}`,
  runId: 'r1',
  filename,
  sizeBytes: 1024,
  status,
  error: status === 'FAILED' ? 'boom' : null,
  channelCount: status === 'COMPLETE' ? 2 : null,
  timeColumn: status === 'COMPLETE' ? 'timestamp' : null,
});

const goodState = (jobs: ReturnType<typeof job>[]) => ({
  data: { ingestJobs: jobs },
  error: undefined,
  fetching: false,
});

const section = () => (
  <MemoryRouter>
    <TelemetrySection runId="r1" onUpload={() => undefined} refreshSignal={0} />
  </MemoryRouter>
);

describe('TelemetrySection polling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.jobsRefetch.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls every 2s while a job is in flight', () => {
    mocks.jobsState = goodState([job('INGESTING')]);
    render(section());
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(mocks.jobsRefetch).toHaveBeenCalledTimes(2);
  });

  // R-12 (review round 1): a transient poll error must not end polling —
  // the jobs keep settling server-side. Fall back to the last successful
  // read while the current one errors; stop only when a good read says all
  // settled.
  it('keeps polling through a transient error, then stops once settled', () => {
    mocks.jobsState = goodState([job('INGESTING')]);
    const view = render(section());
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(mocks.jobsRefetch).toHaveBeenCalledTimes(1);

    // Transient network error: the data read fails, the callout shows —
    // but polling must continue off the last known state.
    mocks.jobsState = {
      data: undefined,
      error: new Error('network down'),
      fetching: false,
    };
    view.rerender(section());
    expect(screen.getByRole('alert')).toHaveTextContent('network down');
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(mocks.jobsRefetch).toHaveBeenCalledTimes(3);

    // The read recovers and reports everything settled: polling ends.
    mocks.jobsState = goodState([job('COMPLETE')]);
    view.rerender(section());
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(mocks.jobsRefetch).toHaveBeenCalledTimes(3);
  });

  it('does not poll when no job is in flight', () => {
    mocks.jobsState = goodState([job('COMPLETE')]);
    render(section());
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(mocks.jobsRefetch).not.toHaveBeenCalled();
  });
});

// The Explore jump moved to the run page header (RunInfo) in Mark's demo
// pass — its tests live in RunInfo.test.tsx now. What's left here is the
// three status columns and their PER-COLUMN collapse (Mark's refinement:
// "instead of making the entire ingest jobs section collapsible — each
// column was collapsible"): the section stays visible, each list folds
// independently, failures live in a strip (never a column), and In
// progress re-opens when a burst starts.
describe('TelemetrySection jobs columns', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const toggleFor = (title: string) =>
    screen.getByRole('button', { name: new RegExp(`^${title}`) });
  // The list is labelled by its toggle button. queryByRole('list') canNOT
  // see a hidden (collapsed) list under either semantic — unmount or the
  // CR-4-5 hidden-mount — so the collapsed DOM contract is asserted with
  // getElementById below, not through this helper.
  const listFor = (title: string) =>
    screen.queryByRole('list', { name: new RegExp(`^${title}`) });

  it('renders the three columns open by default, each toggleable alone', () => {
    mocks.jobsState = goodState([
      job('RECEIVED', 'queued.parquet'),
      job('INGESTING', 'working.parquet'),
      job('COMPLETE', 'done.parquet'),
    ]);
    render(section());

    expect(toggleFor('Queued')).toHaveAttribute('aria-expanded', 'true');
    expect(listFor('Queued')).toBeTruthy();
    expect(listFor('In progress')).toBeTruthy();
    expect(listFor('Ingested')).toBeTruthy();

    // Fold ONE column: its list is HIDDEN, not unmounted (CR-4-5 — the
    // toggle's aria-controls must keep resolving), its count stays in the
    // header, and the other columns are untouched.
    fireEvent.click(toggleFor('Queued'));
    expect(toggleFor('Queued')).toHaveAttribute('aria-expanded', 'false');
    expect(toggleFor('Queued')).toHaveTextContent('(1)');
    const queuedList = document.getElementById('jobs-queued-list');
    expect(queuedList).toBeTruthy();
    expect(queuedList?.hidden).toBe(true);
    expect(toggleFor('Queued')).toHaveAttribute(
      'aria-controls',
      'jobs-queued-list',
    );
    expect(listFor('In progress')).toBeTruthy();
    expect(listFor('Ingested')).toBeTruthy();

    // …and unfolds again.
    fireEvent.click(toggleFor('Queued'));
    expect(listFor('Queued')).toBeTruthy();
  });

  it('groups the jobs into Queued / In progress / Ingested', () => {
    mocks.jobsState = goodState([
      job('RECEIVED', 'queued.parquet'),
      job('INGESTING', 'working.parquet'),
      job('COMPLETE', 'done.parquet'),
    ]);
    render(section());

    expect(within(listFor('Queued')!).getByText('queued.parquet')).toBeTruthy();
    expect(
      within(listFor('In progress')!).getByText('working.parquet'),
    ).toBeTruthy();
    expect(within(listFor('In progress')!).getByText('ingesting')).toBeTruthy();
    expect(
      within(listFor('Ingested')!).getByText('done.parquet'),
    ).toBeTruthy();
    // …and each item stays in ITS list.
    expect(
      within(listFor('Queued')!).queryByText('working.parquet'),
    ).toBeNull();
    expect(
      within(listFor('Ingested')!).queryByText('queued.parquet'),
    ).toBeNull();
  });

  it('an empty column says so', () => {
    mocks.jobsState = goodState([
      job('RECEIVED', 'queued.parquet'),
      job('COMPLETE', 'done.parquet'),
    ]);
    render(section());
    expect(within(listFor('In progress')!).getByText('None')).toBeTruthy();
    expect(within(listFor('Queued')!).queryByText('None')).toBeNull();
  });

  it('surfaces FAILED jobs in a strip — never inside a column', () => {
    mocks.jobsState = goodState([
      job('COMPLETE', 'done.parquet'),
      job('FAILED', 'bad.parquet'),
    ]);
    render(section());

    const strip = screen.getByRole('alert');
    expect(strip).toHaveTextContent('bad.parquet');
    expect(strip).toHaveTextContent('boom');
    expect(strip).toHaveTextContent('re-upload the file to retry');
    expect(within(listFor('Ingested')!).queryByText('bad.parquet')).toBeNull();
  });

  it('re-opens In progress when a burst starts, respects a manual fold mid-burst', () => {
    // Settled at mount: the In progress column is open, showing None.
    mocks.jobsState = goodState([job('COMPLETE', 'done.parquet')]);
    const view = render(section());
    expect(listFor('In progress')).toBeTruthy();

    // The user folds it…
    fireEvent.click(toggleFor('In progress'));
    expect(listFor('In progress')).toBeNull();

    // …a job starts ingesting: the 0→non-zero transition re-opens it.
    mocks.jobsState = goodState([
      job('COMPLETE', 'done.parquet'),
      job('INGESTING', 'working.parquet'),
    ]);
    view.rerender(section());
    expect(listFor('In progress')).toBeTruthy();
    expect(
      within(listFor('In progress')!).getByText('working.parquet'),
    ).toBeTruthy();

    // A manual fold MID-BURST stays folded: the re-open rides the
    // transition only, and further renders/polls must not fight the user.
    fireEvent.click(toggleFor('In progress'));
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    view.rerender(section());
    expect(listFor('In progress')).toBeNull();
    expect(toggleFor('In progress')).toHaveTextContent('(1)');
  });
});
