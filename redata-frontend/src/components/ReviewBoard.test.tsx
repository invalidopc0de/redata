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
  channelsDoc: { kind: 'channels' },
  runningRefetch: vi.fn(),
  detailRefetch: vi.fn(),
  channelsRefetch: vi.fn(),
  runningState: null as unknown,
  detailState: null as unknown,
  channelsState: null as unknown,
  // The router seam (below): the polling-guard pin holds the selection
  // absent while reviews run — the state the real auto-select would never
  // leave the board in.
  holdSelection: false,
  searchParams: new URLSearchParams(),
  setSearchParams: vi.fn(),
}));

vi.mock('urql', () => ({
  useQuery: ({ query }: { query: unknown }) => {
    if (query === mocks.runningDoc) {
      return [mocks.runningState, mocks.runningRefetch];
    }
    if (query === mocks.channelsDoc) {
      return [mocks.channelsState, mocks.channelsRefetch];
    }
    return [mocks.detailState, mocks.detailRefetch];
  },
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
  runChannelsQuery: mocks.channelsDoc,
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

function check(status: string, name: string, severity = 'ERROR') {
  return {
    verification: 'structural',
    check: name,
    params: '{}',
    status,
    severity,
    message: `${name} message`,
    details: severity === 'WARNING' ? null : '{"evidence": 1}',
    recordedAt: '2026-12-11T03:05:00.123000Z',
    offenses: [] as { channel: string; from: string; to: string | null }[],
    offensesTruncated: 0,
  };
}

/** A check carrying offense anchors (reviews amendment A2). */
function checkWithOffenses(
  name: string,
  offenses: { channel: string; from: string; to: string | null }[],
  truncated = 0,
) {
  return { ...check('FAIL', name), offenses, offensesTruncated: truncated };
}

const anchor = (seconds: number, to?: number) => ({
  channel: 'eng.thrust',
  from: `2026-12-12T07:52:${String(seconds).padStart(2, '0')}.000000Z`,
  to:
    to === undefined
      ? null
      : `2026-12-12T07:52:${String(to).padStart(2, '0')}.000000Z`,
});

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
  mocks.channelsRefetch.mockClear();
  mocks.runningState = goodRunning([]);
  mocks.detailState = {
    data: undefined,
    error: undefined,
    fetching: false,
  };
  mocks.channelsState = {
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

describe('ReviewBoard left pane', () => {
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
    // The detail pane prompts for a selection.
    expect(screen.getByText('Select a review.')).toBeTruthy();
  });

  it('auto-selects the first running review when the address carries no selection', () => {
    // US-review.board's AC: the left pane "groups them by run and selects
    // the first" — the oldest, the pane's first row — with no click, and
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
    // The detail pane renders the auto-selected review's sections.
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
    // The deep link names a FINISHED review: the left pane must show it
    // (under its run's group) so the detail pane is never orphaned (D5).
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

describe('ReviewBoard detail pane', () => {
  const twoVerifications = [
    {
      name: 'structural',
      status: 'FAIL',
      firstRecordedAt: startedAt,
      checks: [
        check('FAIL', 'thrust-in-range'),
        check('PASS', 'boom-separator', 'WARNING'),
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

  it('opens the first failing verification and folds the rest (A1 default)', () => {
    // A1's recorded choice: the first verification whose aggregate is
    // fail or error opens by default — here `structural` (FAIL) — with
    // every other section folded until clicked.
    render(board(['/reviews?review=r1']));

    const structural = screen.getByRole('button', { name: /structural/ });
    const thermal = screen.getByRole('button', { name: /thermal/ });
    expect(structural).toHaveAttribute('aria-expanded', 'true');
    expect(thermal).toHaveAttribute('aria-expanded', 'false');
    // The open section lists its checks; the folded one does not.
    expect(screen.getByRole('button', { name: /thrust-in-range/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /skin-temp/ })).toBeNull();
  });

  it('with no fail or error, opens the first verification (A1 default)', () => {
    mocks.detailState = goodDetail(
      detailReview('r1', 'run-a', 'Alpha', [
        {
          name: 'structural',
          status: 'PASS',
          firstRecordedAt: startedAt,
          checks: [check('PASS', 'thrust-in-range')],
        },
        {
          name: 'thermal',
          status: 'PASS',
          firstRecordedAt: startedAt,
          checks: [check('PASS', 'skin-temp')],
        },
      ]),
    );
    render(board(['/reviews?review=r1']));

    expect(
      screen.getByRole('button', { name: /structural/ }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('button', { name: /thermal/ }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: /thrust-in-range/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /skin-temp/ })).toBeNull();
  });

  it('a section folds and unfolds on its header, keeping check state', async () => {
    const user = userEvent.setup();
    render(board(['/reviews?review=r1']));

    const thermal = screen.getByRole('button', { name: /thermal/ });
    await user.click(thermal);
    expect(thermal).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /skin-temp/ })).toBeTruthy();

    // Folding again hides the region (kept mounted, `hidden` when folded).
    await user.click(thermal);
    expect(thermal).toHaveAttribute('aria-expanded', 'false');
    const regionId = thermal.getAttribute('aria-controls');
    expect(document.getElementById(regionId!)!.hidden).toBe(true);
  });

  it('a check expands to its message and details, and folds again', async () => {
    const user = userEvent.setup();
    render(board(['/reviews?review=r1']));

    const toggle = screen.getByRole('button', { name: /thrust-in-range/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const regionId = toggle.getAttribute('aria-controls');
    expect(regionId).toBeTruthy();
    expect(document.getElementById(regionId!)!.hidden).toBe(true);

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const region = document.getElementById(regionId!);
    expect(region!.hidden).toBe(false);
    // The full message and the pretty-printed details live in the region
    // (the row's truncated message is a sibling, not the region's text).
    expect(within(region!).getByText('thrust-in-range message')).toBeTruthy();
    expect(within(region!).getByText(/"evidence": 1/)).toBeTruthy();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(regionId!)!.hidden).toBe(true);
  });

  it('the header carries the stamp, the running badge, and the chip counts', () => {
    // The chips partition the check rows: fail counts error-severity
    // fails, warning counts warning-severity fails (D3's split); here
    // 2 pass, 1 fail, 1 warning-severity fail, 1 error, 1 skip = 6.
    mocks.detailState = goodDetail(
      detailReview(
        'r1',
        'run-a',
        'Alpha',
        [
          {
            name: 'structural',
            status: 'FAIL',
            firstRecordedAt: startedAt,
            checks: [
              check('PASS', 'a-pass'),
              check('PASS', 'b-pass'),
              check('FAIL', 'c-fail'),
              check('FAIL', 'd-warn', 'WARNING'),
              check('ERROR', 'e-error'),
              check('SKIP', 'f-skip'),
            ],
          },
        ],
        { metadata: '{"vehicle": "pf07", "stage": "6"}' },
      ),
    );
    render(board(['/reviews?review=r1']));

    // The running badge and the started/running/schema stamp.
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.getByText(/schema v1/)).toBeTruthy();
    // The chip row's arithmetic (zero-count chips stay hidden).
    const chips = screen.getAllByRole('generic').filter((el) =>
      /^\d+ (checks|pass|fail|error|warning|skip)$/.test(
        (el.textContent ?? '').trim(),
      ),
    );
    const chipText = chips.map((el) => el.textContent!.trim());
    expect(chipText).toContain('6 checks');
    expect(chipText).toContain('2 pass');
    expect(chipText).toContain('1 fail');
    expect(chipText).toContain('1 error');
    expect(chipText).toContain('1 warning');
    expect(chipText).toContain('1 skip');
    // The client metadata renders as the properties grid (scoped to the
    // grid: the chip row's bold digits would collide otherwise).
    const grid = document.querySelector('dl')!;
    expect(within(grid).getByText('vehicle')).toBeTruthy();
    expect(within(grid).getByText('pf07')).toBeTruthy();
    expect(within(grid).getByText('stage')).toBeTruthy();
    expect(within(grid).getByText('6')).toBeTruthy();
  });

  it('a finished review carries its verdict badge, not the running one', () => {
    mocks.detailState = goodDetail(
      detailReview('r1', 'run-a', 'Alpha', twoVerifications, {
        status: 'COMPLETE',
        verdict: 'FAIL',
        finishedAt: '2026-12-11T04:30:00.000000Z',
      }),
    );
    render(board(['/reviews?review=r1']));

    expect(screen.queryByText('Running')).toBeNull();
    // The verdict badge in the header (scoped to the destructive variant:
    // the fail chip's direct text also reads "fail").
    const header = document.querySelector('header')!;
    expect(
      within(header).getByText('fail', {
        selector: '[data-variant="destructive"]',
      }),
    ).toBeTruthy();
    expect(within(header).getByText(/ran 1h 30m/)).toBeTruthy();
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
      // ...and the icon's tone (the visual half of the mapping). The
      // caret is the button's first svg; the status icon is the second.
      const svgs = button.querySelectorAll('svg');
      expect(svgs[1]?.getAttribute('class')).toContain(tone);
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

describe('ReviewBoard offense chips (amendment A2)', () => {
  /** A board with one verification carrying the given checks; the run's
   * channel list drives the chips' presence check (null = unsettled). */
  function boardWithChecks(
    checks: unknown[],
    channels: string[] | null = null,
  ) {
    mocks.runningState = goodRunning([runningReview('r1', 'run-a', 'Alpha')]);
    mocks.detailState = goodDetail(
      detailReview('r1', 'run-a', 'Alpha', [
        {
          name: 'structural',
          status: 'FAIL',
          firstRecordedAt: startedAt,
          checks,
        },
      ]),
    );
    mocks.channelsState =
      channels === null
        ? { data: undefined, error: undefined, fetching: false }
        : {
            data: { runChannels: channels.map((name) => ({ name })) },
            error: undefined,
            fetching: false,
          };
    return (
      <MemoryRouter initialEntries={['/reviews?review=r1']}>
        <LocationProbe />
        <ReviewBoard />
      </MemoryRouter>
    );
  }

  function expandCheck(name: string) {
    const toggle = screen.getByRole('button', { name: new RegExp(name) });
    act(() => {
      toggle.click();
    });
    return toggle;
  }

  it('carries the raw total on the collapsed row', () => {
    render(
      boardWithChecks([
        checkWithOffenses('thrust', [anchor(0), anchor(4), anchor(30)]),
      ]),
    );
    // The collapsed count chip is the RAW total — merged chips are the
    // expanded row's business (A2 addendum).
    const row = screen.getByRole('button', { name: /thrust/ });
    expect(row.textContent).toContain('3 offenses');
  });

  it('lists the merged chips under the expanded message', () => {
    render(
      boardWithChecks([
        checkWithOffenses('thrust', [anchor(0), anchor(4), anchor(30)]),
      ]),
    );
    expandCheck('thrust');
    // 0s and 4s merge (within the 5s gap); 30s stands alone.
    expect(
      screen.getByRole('button', { name: /07:52:00 → 07:52:04 · 2 offenses/ }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /^07:52:30/ })).toBeTruthy();
    expect(screen.getByText('offenses')).toBeTruthy();
  });

  it('a chip jumps to Explore with the additive params', async () => {
    const user = userEvent.setup();
    render(boardWithChecks([checkWithOffenses('thrust', [anchor(0, 40)])]));
    expandCheck('thrust');
    await user.click(
      screen.getByRole('button', { name: /07:52:00 → 07:52:40/ }),
    );
    const search = screen.getByTestId('loc').textContent ?? '';
    expect(search).toContain('run=run-a');
    expect(search).toContain('chan=eng.thrust');
    expect(search).toContain('from=2026-12-12T07%3A52%3A00.000000Z');
    expect(search).toContain('to=2026-12-12T07%3A52%3A40.000000Z');
    expect(search).toContain('check=thrust');
  });

  it('shows at most eight chips until show all', async () => {
    const user = userEvent.setup();
    const anchors = Array.from({ length: 10 }, (_, i) => anchor(i * 6));
    render(boardWithChecks([checkWithOffenses('thrust', anchors)]));
    expandCheck('thrust');

    const toggle = screen.getByRole('button', { name: 'show all (10)' });
    const chips = () =>
      screen
        .getAllByRole('button')
        .filter((b) => /07:5\d:/.test(b.textContent ?? ''));
    expect(chips()).toHaveLength(8);

    await user.click(toggle);
    expect(chips()).toHaveLength(10);
    expect(
      screen.getByRole('button', { name: 'show fewer' }),
    ).toBeTruthy();
  });

  it('disables a chip whose channel the run lacks, with a reason', () => {
    render(
      boardWithChecks(
        [checkWithOffenses('thrust', [anchor(0)])],
        ['some.other.channel'],
      ),
    );
    expandCheck('thrust');
    const chip = screen.getByRole('button', { name: /07:52:00/ });
    expect((chip as HTMLButtonElement).disabled).toBe(true);
    expect(chip.getAttribute('title')).toContain('is not in run');
  });

  it('surfaces the record-time truncation count', () => {
    render(boardWithChecks([checkWithOffenses('thrust', [anchor(0)], 7)]));
    expandCheck('thrust');
    expect(
      screen.getByText('7 more offenses truncated at record time'),
    ).toBeTruthy();
  });

  it('renders a check without offenses exactly as today', () => {
    render(boardWithChecks([check('PASS', 'clean')]));
    expect(
      screen.getByRole('button', { name: /clean/ }).textContent,
    ).not.toContain('offense');
    expect(screen.queryByText('offenses')).toBeNull();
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
    // The pane still lists the last good review.
    expect(screen.getByRole('button', { name: /review r1/ })).toBeTruthy();
  });
});
