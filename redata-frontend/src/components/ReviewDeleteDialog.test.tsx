import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReviewDeleteDialog } from './ReviewDeleteDialog';

// The delete confirmation's contract (reviews design A5): the confirm
// calls the mutation with the review's id; the description names the
// review, its check count (from the detail query), and the permanence;
// the server's rejection (the creator-or-admin gate) shows its reason in
// the dialog. The urql hooks are stubbed; the documents dispatch the
// mocks by identity.

const { deleteMock, detailState } = vi.hoisted(() => ({
  deleteMock: vi.fn(),
  detailState: {
    current: {
      data: undefined,
      error: undefined,
      fetching: false,
    } as unknown,
  },
}));

vi.mock('urql', async () => {
  const ops =
    await vi.importActual<typeof import('@/api/operations')>(
      '@/api/operations',
    );
  return {
    useMutation: (doc: unknown) => {
      if (doc === ops.deleteReviewDocument) return [null, deleteMock];
      return [null, vi.fn()];
    },
    useQuery: ({ query }: { query: unknown }) => {
      if (query === ops.reviewQuery) return [detailState.current, vi.fn()];
      return [{ data: undefined, error: undefined, fetching: false }, vi.fn()];
    },
  };
});

const REVIEW = { id: 'rev-1', name: 'post-flight-v7' };

/** A detail payload carrying the given check counts per verification. */
function detailWithChecks(counts: number[]) {
  return {
    data: {
      review: {
        id: REVIEW.id,
        verifications: counts.map((count, i) => ({
          name: `v${i}`,
          status: 'PASS',
          firstRecordedAt: '2026-12-11T03:00:00.000000Z',
          checks: Array.from({ length: count }, (_, j) => ({
            verification: `v${i}`,
            check: `c${j}`,
            params: '{}',
            status: 'PASS',
            severity: 'ERROR',
            message: '',
            details: null,
            recordedAt: '2026-12-11T03:00:00.000000Z',
            offenses: [],
            offensesTruncated: 0,
          })),
        })),
      },
    },
    error: undefined,
    fetching: false,
  };
}

function harness(over: { review?: typeof REVIEW | null } = {}) {
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  render(
    <ReviewDeleteDialog
      review={over.review === undefined ? REVIEW : over.review}
      onClose={onClose}
      onDeleted={onDeleted}
    />,
  );
  return { onClose, onDeleted };
}

beforeEach(() => {
  deleteMock.mockReset();
  detailState.current = { data: undefined, error: undefined, fetching: false };
});

describe('ReviewDeleteDialog', () => {
  it('stays shut with no review pending', () => {
    harness({ review: null });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('the description names the review, its check count, and the permanence', () => {
    detailState.current = detailWithChecks([3, 2]);
    harness();
    const description = screen.getByRole('alertdialog');
    expect(description.textContent).toContain('post-flight-v7');
    expect(description.textContent).toContain('5 recorded checks');
    expect(description.textContent).toContain('This cannot be undone.');
  });

  it('a single check reads as one check', () => {
    detailState.current = detailWithChecks([1]);
    harness();
    expect(screen.getByRole('alertdialog').textContent).toContain(
      '1 recorded check is deleted with it',
    );
  });

  it('while the count loads, the description stays honest without it', () => {
    harness();
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'Its recorded checks are deleted with it.',
    );
  });

  it('the confirm calls the mutation with the review id, then onDeleted', async () => {
    deleteMock.mockResolvedValue({ error: undefined });
    const { onDeleted } = harness();

    await userEvent.click(screen.getByRole('button', { name: /^Delete$/ }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    expect(deleteMock).toHaveBeenCalledWith({ id: 'rev-1' });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("the server's rejection shows the reason in the dialog", async () => {
    deleteMock.mockResolvedValue({
      error: {
        message:
          'deleting this review requires being its creator or the admin tier instance-wide',
      },
    });
    const { onDeleted } = harness();

    await userEvent.click(screen.getByRole('button', { name: /^Delete$/ }));

    expect(
      await screen.findByText(/requires being its creator or the admin tier/),
    ).toBeTruthy();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('cancel closes without deleting', async () => {
    const { onClose, onDeleted } = harness();

    await userEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(deleteMock).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
