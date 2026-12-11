import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ReviewsSection } from './ReviewsSection';

// urql's useQuery is the section's only data source: mocked to drive the
// grouping and the deep links (D6).
const mocks = vi.hoisted(() => ({
  doc: { kind: 'reviews' },
  refetch: vi.fn(),
  state: null as unknown,
}));

vi.mock('urql', () => ({
  useQuery: () => [mocks.state, mocks.refetch],
}));

vi.mock('@/api/operations', () => ({
  reviewsQuery: mocks.doc,
}));

const startedAt = '2026-12-11T03:00:00.000000Z';

function review(
  id: string,
  name: string,
  status: string,
  verdict: string | null,
) {
  return {
    id,
    name,
    status,
    verdict,
    startedAt,
    finishedAt: verdict === null ? null : '2026-12-11T04:30:00.000000Z',
  };
}

function good(reviews: unknown[]) {
  return { data: { reviews }, error: undefined, fetching: false };
}

function section() {
  return (
    <MemoryRouter>
      <ReviewsSection runId="r1" />
    </MemoryRouter>
  );
}

describe('ReviewsSection', () => {
  it('groups the run reviews by status', () => {
    mocks.state = good([
      review('rev-1', 'post-flight-v7', 'RUNNING', null),
      review('rev-2', 'post-flight-v6', 'COMPLETE', 'PASS'),
      review('rev-3', 'static-fire-1', 'COMPLETE', 'FAIL'),
      review('rev-4', 'hover-qual-2', 'COMPLETE', 'INCOMPLETE'),
    ]);
    render(section());

    expect(screen.getByText(/Running/)).toBeTruthy();
    expect(screen.getByText(/Complete — pass/)).toBeTruthy();
    expect(screen.getByText(/Complete — fail/)).toBeTruthy();
    expect(screen.getByText(/Complete — incomplete/)).toBeTruthy();
    // Every row is present with its name.
    for (const name of [
      'post-flight-v7',
      'post-flight-v6',
      'static-fire-1',
      'hover-qual-2',
    ]) {
      expect(screen.getByRole('link', { name: new RegExp(name) })).toBeTruthy();
    }
  });

  it('every row deep-links to the board with its review selected', () => {
    mocks.state = good([
      review('rev-1', 'post-flight-v7', 'RUNNING', null),
      review('rev-3', 'static-fire-1', 'COMPLETE', 'FAIL'),
    ]);
    render(section());

    const links = screen.getAllByRole('link');
    const hrefs = links.map((l) => l.getAttribute('href'));
    expect(hrefs).toContain('/reviews?review=rev-1');
    expect(hrefs).toContain('/reviews?review=rev-3');
  });

  it('shows the empty state when the run has no reviews', () => {
    mocks.state = good([]);
    render(section());
    expect(screen.getByText('No reviews yet.')).toBeTruthy();
  });

  it('surfaces a server error as an alert', () => {
    mocks.state = {
      data: undefined,
      error: new Error('run not found'),
      fetching: false,
    };
    render(section());
    expect(screen.getByRole('alert')).toHaveTextContent('run not found');
  });
});
