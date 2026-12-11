import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ReviewBoard } from './ReviewBoard';

// urql's useQuery is the board's only data source: two queries (the
// running list and the selected review's detail), mocked per document so
// the tests drive each independently and count the poll refetches (D4).
const mocks = vi.hoisted(() => ({
  runningDoc: { kind: 'running' },
  detailDoc: { kind: 'detail' },
  runningRefetch: vi.fn(),
  detailRefetch: vi.fn(),
  runningState: null as unknown,
  detailState: null as unknown,
}));

vi.mock('urql', () => ({
  useQuery: ({ query }: { query: unknown }) =>
    query === mocks.runningDoc
      ? [mocks.runningState, mocks.runningRefetch]
      : [mocks.detailState, mocks.detailRefetch],
}));

vi.mock('@/api/operations', () => ({
  runningReviewsQuery: mocks.runningDoc,
  reviewQuery: mocks.detailDoc,
}));

const startedAt = '2026-12-11T03:00:00.000000Z';

function runningReview(
  id: string,
  runId: string,
  runName: string,
  name?: string,
) {
  return {
    id,
    runId,
    run: { id: runId, name: runName },
    name: name ?? `review ${id}`,
    status: 'RUNNING' as const,
    verdict: null,
    startedAt,
    finishedAt: null,
    schemaVersion: 1,
  };
}

function check(status: string, name: string, severity = 'error') {
  return {
    verification: 'structural',
    check: name,
    params: '{}',
    status,
    severity,
    message: `${name} message`,
    details: severity === 'warning' ? null : '{"evidence": 1}',
    recordedAt: '2026-12-11T03:05:00.123000Z',
  };
}

function detailReview(
  id: string,
  runId: string,
  runName: string,
  verifications: unknown[],
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    runId,
    run: { id: runId, name: runName },
    name: `review ${id}`,
    status: 'RUNNING',
    verdict: null,
    startedAt,
    finishedAt: null,
    metadata: '{}',
    schemaVersion: 1,
    verifications,
    ...extra,
  };
}

function goodRunning(reviews: unknown[]) {
  return { data: { runningReviews: reviews }, error: undefined, fetching: false };
}

function goodDetail(review: unknown) {
  return { data: { review }, error: undefined, fetching: false };
}

function board(initialEntries = ['/reviews']) {
  return (
    <MemoryRouter initialEntries={initialEntries}>
      <ReviewBoard />
    </MemoryRouter>
  );
}

beforeEach(() => {
  mocks.runningRefetch.mockClear();
  mocks.detailRefetch.mockClear();
  mocks.runningState = goodRunning([]);
  mocks.detailState = {
    data: undefined,
    error: undefined,
    fetching: false,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ReviewBoard column 1', () => {
  it('groups running reviews by run', () => {
    mocks.runningState = goodRunning([
      runningReview('r1', 'run-a', 'Alpha'),
      runningReview('r2', 'run-a', 'Alpha', 'second on alpha'),
      runningReview('r3', 'run-b', 'Beta'),
    ]);
    render(board());

    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    const buttons = screen.getAllByRole('button');
    const names = buttons.map((b) => b.textContent);
    expect(names.some((t) => t?.includes('review r1'))).toBe(true);
    expect(names.some((t) => t?.includes('second on alpha'))).toBe(true);
    expect(names.some((t) => t?.includes('review r3'))).toBe(true);
  });

  it('shows the empty state when no review runs', () => {
    render(board());
    expect(screen.getByText('No running reviews.')).toBeTruthy();
    // Columns 2 and 3 both prompt for a selection.
    expect(screen.getAllByText('Select a review.')).toHaveLength(2);
  });

  it('selecting a review marks it aria-current and loads its detail', async () => {
    const user = userEvent.setup();
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    mocks.detailState = goodDetail(
      detailReview('r1', 'run-a', 'Alpha', [
        {
          name: 'structural',
          status: 'PASS',
          firstRecordedAt: startedAt,
          checks: [check('PASS', 'thrust-in-range')],
        },
      ]),
    );
    const view = render(board());

    await user.click(screen.getByRole('button', { name: /review r1/ }));
    expect(
      screen.getByRole('button', { name: /review r1/ }),
    ).toHaveAttribute('aria-current', 'true');
    // Column 2 picked up the detail's verification.
    expect(screen.getByRole('button', { name: /structural/ })).toBeTruthy();
    expect(view.container.textContent).toContain('Alpha');
  });

  it('a deep-linked finished review joins its run group marked complete', () => {
    // The deep link names a FINISHED review: column 1 must show it (under
    // its run's group) so the detail columns are never orphaned (D5).
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    mocks.detailState = goodDetail(
      detailReview(
        'r9',
        'run-c',
        'Gamma',
        [
          {
            name: 'structural',
            status: 'FAIL',
            firstRecordedAt: startedAt,
            checks: [check('FAIL', 'thrust-in-range')],
          },
        ],
        {
          status: 'COMPLETE',
          verdict: 'FAIL',
          finishedAt: '2026-12-11T04:30:00.000000Z',
        },
      ),
    );
    render(board(['/reviews?review=r9']));

    // The finished review's run group appears beside the running one.
    expect(screen.getByText('Gamma')).toBeTruthy();
    expect(screen.getByText('Alpha')).toBeTruthy();
    const selected = screen.getByRole('button', { name: /review r9/ });
    expect(selected).toHaveAttribute('aria-current', 'true');
    expect(selected.textContent).toContain('fail');
  });
});

describe('ReviewBoard columns 2 and 3', () => {
  const twoVerifications = [
    {
      name: 'structural',
      status: 'FAIL',
      firstRecordedAt: startedAt,
      checks: [
        check('FAIL', 'thrust-in-range'),
        check('PASS', 'boom-separator', 'warning'),
      ],
    },
    {
      name: 'thermal',
      status: 'PASS',
      firstRecordedAt: startedAt,
      checks: [check('PASS', 'skin-temp')],
    },
  ];

  beforeEach(() => {
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    mocks.detailState = goodDetail(
      detailReview('r1', 'run-a', 'Alpha', twoVerifications),
    );
  });

  it('selection updates column 3 with the verification checks', async () => {
    const user = userEvent.setup();
    render(board(['/reviews?review=r1']));

    // The first verification auto-selects; its checks are listed.
    expect(screen.getByRole('button', { name: /thrust-in-range/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /skin-temp/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: /thermal/ }));
    expect(
      screen.getByRole('button', { name: /thermal/ }),
    ).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: /skin-temp/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /thrust-in-range/ })).toBeNull();
  });

  it('a check expands to its message and details, and folds again', async () => {
    const user = userEvent.setup();
    render(board(['/reviews?review=r1']));

    const toggle = screen.getByRole('button', { name: /thrust-in-range/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const regionId = toggle.getAttribute('aria-controls');
    expect(regionId).toBeTruthy();
    expect(document.getElementById(regionId!)).toBeTruthy();
    expect(document.getElementById(regionId!)!.hidden).toBe(true);

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(regionId!)!.hidden).toBe(false);
    expect(screen.getByText('thrust-in-range message')).toBeTruthy();
    expect(screen.getByText(/"evidence": 1/)).toBeTruthy();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(regionId!)!.hidden).toBe(true);
  });

  it('a running review with no checks yet says so', () => {
    mocks.detailState = goodDetail(
      detailReview('r1', 'run-a', 'Alpha', []),
    );
    render(board(['/reviews?review=r1']));
    expect(screen.getByText('No checks recorded yet.')).toBeTruthy();
  });

  it('an unknown deep link reports not found', () => {
    mocks.runningState = goodRunning([]);
    mocks.detailState = {
      data: { review: null },
      error: undefined,
      fetching: false,
    };
    render(board(['/reviews?review=nope']));
    expect(screen.getByText('Review not found.')).toBeTruthy();
  });
});

describe('ReviewBoard polling (D4)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('polls both queries every 3s while any review runs', () => {
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    render(board());
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(mocks.runningRefetch).toHaveBeenCalledTimes(2);
    expect(mocks.detailRefetch).toHaveBeenCalledTimes(2);
  });

  it('stops polling when no review runs', () => {
    mocks.runningState = goodRunning([]);
    render(board());
    act(() => {
      vi.advanceTimersByTime(9000);
    });
    expect(mocks.runningRefetch).not.toHaveBeenCalled();
    expect(mocks.detailRefetch).not.toHaveBeenCalled();
  });

  it('keeps polling through a transient error off the last good read', () => {
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    const view = render(board());
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(mocks.runningRefetch).toHaveBeenCalledTimes(1);

    // The poll read fails: the callout shows, but the last good read keeps
    // the board honest and polling continues.
    mocks.runningState = {
      data: undefined,
      error: new Error('network down'),
      fetching: false,
    };
    view.rerender(board());
    expect(screen.getByRole('alert')).toHaveTextContent('network down');
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(mocks.runningRefetch).toHaveBeenCalledTimes(2);
    // The column still lists the last good review.
    expect(screen.getByRole('button', { name: /review r1/ })).toBeTruthy();
  });
});
