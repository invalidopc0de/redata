import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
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
  // The router seam (below): the polling-guard pin holds the selection
  // absent while reviews run — the state the real auto-select would never
  // leave the board in.
  holdSelection: false,
  searchParams: new URLSearchParams(),
  setSearchParams: vi.fn(),
}));

vi.mock('urql', () => ({
  useQuery: ({ query }: { query: unknown }) =>
    query === mocks.runningDoc
      ? [mocks.runningState, mocks.runningRefetch]
      : [mocks.detailState, mocks.detailRefetch],
}));

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();
  return {
    ...actual,
    useSearchParams: () => {
      // The real hook runs unconditionally — the hook order stays stable;
      // the guard pin swaps the result for a held (empty) selection.
      const real = actual.useSearchParams();
      return mocks.holdSelection
        ? [mocks.searchParams, mocks.setSearchParams]
        : real;
    },
  };
});

vi.mock('@/api/operations', () => ({
  runningReviewsQuery: mocks.runningDoc,
  reviewQuery: mocks.detailDoc,
}));

/** Shows the address's query string: the auto-select pin reads it to
 * prove the landing selection landed in the URL (shareable state). */
function LocationProbe() {
  const location = useLocation();
  return <p data-testid="loc">{location.search}</p>;
}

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
  mocks.holdSelection = false;
  mocks.searchParams = new URLSearchParams();
  mocks.setSearchParams.mockClear();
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

  it('auto-selects the first running review when the address carries no selection', () => {
    // US-review.board's AC: column 1 "groups them by run and selects the
    // first" — the oldest, the column's first row — with no click, and
    // the selection lands in the address (shareable landing state).
    mocks.runningState = goodRunning([
      runningReview('r1', 'run-a', 'Alpha'),
      runningReview('r2', 'run-b', 'Beta'),
    ]);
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
    render(
      <MemoryRouter initialEntries={['/reviews']}>
        <LocationProbe />
        <ReviewBoard />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole('button', { name: /review r1/ }),
    ).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: /review r2/ })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.getByTestId('loc').textContent).toContain('review=r1');
    // Column 2 renders the auto-selected review's verifications.
    expect(screen.getByRole('button', { name: /structural/ })).toBeTruthy();
  });

  it('clicking another review moves the selection', async () => {
    const user = userEvent.setup();
    mocks.runningState = goodRunning([
      runningReview('r1', 'run-a', 'Alpha'),
      runningReview('r2', 'run-b', 'Beta'),
    ]);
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
    render(board());

    // The auto-selection landed on the first review...
    expect(
      screen.getByRole('button', { name: /review r1/ }),
    ).toHaveAttribute('aria-current', 'true');
    // ...and a click moves it.
    await user.click(screen.getByRole('button', { name: /review r2/ }));
    expect(
      screen.getByRole('button', { name: /review r2/ }),
    ).toHaveAttribute('aria-current', 'true');
    expect(
      screen.getByRole('button', { name: /review r1/ }),
    ).not.toHaveAttribute('aria-current');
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

  it('renders each aggregate status with its own icon mapping', () => {
    // CR-r1-8: one assertion per aggregate status (D3) — the sr-only
    // label and the icon's tone class pin the STATUS_STYLE mapping, so
    // swapping two entries (say ERROR and WARNING) can no longer pass.
    const rows: [name: string, status: string, label: string, tone: string][] =
      [
        ['agg-fail', 'FAIL', 'fail', 'text-destructive'],
        ['agg-error', 'ERROR', 'error', 'text-orange-500'],
        ['agg-warning', 'WARNING', 'warning', 'text-amber-500'],
        ['agg-pass', 'PASS', 'pass', 'text-green-600'],
        ['agg-skip', 'SKIP', 'skip', 'text-muted-foreground'],
      ];
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    mocks.detailState = goodDetail(
      detailReview(
        'r1',
        'run-a',
        'Alpha',
        rows.map(([name, status]) => ({
          name,
          status,
          firstRecordedAt: startedAt,
          checks: [],
        })),
      ),
    );
    render(board(['/reviews?review=r1']));

    for (const [name, , label, tone] of rows) {
      const button = screen.getByRole('button', { name: new RegExp(name) });
      // The accessible status text beside the icon...
      expect(
        within(button).getByText(label, { exact: true }).textContent,
      ).toBe(label);
      // ...and the icon's tone (the visual half of the mapping).
      const svg = button.querySelector('svg');
      expect(svg?.getAttribute('class')).toContain(tone);
    }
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

  it('an open board with no selection issues no detail refetch on tick', () => {
    // CR-r1-3: urql's refetch bypasses pause, so the tick must guard the
    // detail refetch on a selection existing — an unguarded tick fires a
    // doomed review(id: "") request every interval per open board. The
    // router seam holds the selection absent (the auto-select's write is
    // swallowed) while reviews run: exactly the state the guard exists
    // for.
    mocks.holdSelection = true;
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    render(board());
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(mocks.runningRefetch).toHaveBeenCalledTimes(2);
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
