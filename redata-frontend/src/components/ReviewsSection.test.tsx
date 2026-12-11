import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ReviewsSection } from './ReviewsSection';

// urql's useQuery is the section's only data source: mocked to drive the
// grouping and the deep links (D6). useMutation serves the delete dialog
// (A5), which the section renders shut until a row's delete control opens
// it.
const mocks = vi.hoisted(() => ({
  doc: { kind: 'reviews' },
  deleteDoc: { kind: 'delete-review' },
  detailDoc: { kind: 'review-detail' },
  refetch: vi.fn(),
  deleteMock: vi.fn(),
  state: null as unknown,
}));

vi.mock('urql', () => ({
  useQuery: () => [mocks.state, mocks.refetch],
  useMutation: (doc: unknown) => {
    if (doc === mocks.deleteDoc) return [null, mocks.deleteMock];
    return [null, vi.fn()];
  },
}));

vi.mock('@/api/operations', () => ({
  reviewsQuery: mocks.doc,
  // The delete dialog (A5) renders inside the section: its documents
  // dispatch the mocks by identity above.
  deleteReviewDocument: mocks.deleteDoc,
  reviewQuery: mocks.detailDoc,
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

  it('every row carries a delete control (A5)', () => {
    mocks.state = good([
      review('rev-1', 'post-flight-v7', 'RUNNING', null),
      review('rev-3', 'static-fire-1', 'COMPLETE', 'FAIL'),
    ]);
    render(section());

    // The control is not client-gated (the tag idiom): the server's
    // creator-or-admin gate refuses with a reason in the dialog.
    expect(
      screen.getByRole('button', { name: 'Delete review post-flight-v7' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Delete review static-fire-1' }),
    ).toBeTruthy();
  });

  it('the delete control opens the confirmation and cancel closes it', async () => {
    const user = userEvent.setup();
    mocks.state = good([review('rev-1', 'post-flight-v7', 'RUNNING', null)]);
    render(section());

    await user.click(
      screen.getByRole('button', { name: 'Delete review post-flight-v7' }),
    );
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('post-flight-v7');

    await user.click(screen.getByRole('button', { name: /^Cancel$/ }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mocks.deleteMock).not.toHaveBeenCalled();
  });

  it('a confirmed delete refetches the list', async () => {
    const user = userEvent.setup();
    mocks.deleteMock.mockResolvedValue({ error: undefined });
    mocks.state = good([review('rev-1', 'post-flight-v7', 'RUNNING', null)]);
    render(section());

    await user.click(
      screen.getByRole('button', { name: 'Delete review post-flight-v7' }),
    );
    await user.click(screen.getByRole('button', { name: /^Delete$/ }));

    await vi.waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
    expect(mocks.deleteMock).toHaveBeenCalledWith({ id: 'rev-1' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
