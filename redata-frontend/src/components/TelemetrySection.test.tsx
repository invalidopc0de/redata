import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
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

const job = (status: string) => ({
  id: `j-${status}`,
  runId: 'r1',
  filename: 'chunk-0001.parquet',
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

describe('TelemetrySection explore jump', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // The flat "Ingested channels" table is gone (stream-hierarchy D10 half
  // 2); the jump to plotting stays, keyed off the jobs.
  it('offers the Explore jump once the run has jobs', () => {
    mocks.jobsState = goodState([job('COMPLETE')]);
    render(section());
    const link = screen.getByRole('link', { name: /Explore channels/ });
    expect(link.getAttribute('href')).toBe('/explore?run=r1');
    expect(screen.queryByText('Ingested channels')).toBeNull();
  });

  it('has no jump when there is no telemetry', () => {
    mocks.jobsState = goodState([]);
    render(section());
    expect(screen.queryByRole('link', { name: /Explore channels/ })).toBeNull();
    expect(screen.getByText('No telemetry yet.')).toBeTruthy();
  });
});
