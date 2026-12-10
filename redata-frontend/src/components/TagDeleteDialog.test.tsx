import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TagDeleteDialog } from './TagDeleteDialog';
import type { Tag } from '@/api/tags';

// The delete confirmation's contract (design D6 / REQ-ann.manage): the
// confirm calls the mutation with the tag's id; the server's rejection
// shows its reason in the dialog AND announces; success calls onDeleted.
// The urql hooks are stubbed; the documents dispatch the mocks by identity.

const { deleteMock } = vi.hoisted(() => ({ deleteMock: vi.fn() }));

vi.mock('urql', async () => {
  const ops =
    await vi.importActual<typeof import('@/api/operations')>(
      '@/api/operations',
    );
  return {
    useMutation: (doc: unknown) => {
      if (doc === ops.deleteAnnotationDocument) return [null, deleteMock];
      return [null, vi.fn()];
    },
  };
});

const TAG: Tag = {
  id: 'tag-1',
  runId: 'run-1',
  channelId: null,
  start: '2026-12-10T08:00:00.000000Z',
  end: null,
  name: 'max Q',
  metadata: [],
  createdAt: '2026-12-10T08:00:00Z',
  updatedAt: '2026-12-10T08:00:00Z',
};

function harness(over: { tag?: Tag | null } = {}) {
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  const onNotice = vi.fn();
  render(
    <TagDeleteDialog
      tag={over.tag === undefined ? TAG : over.tag}
      onClose={onClose}
      onDeleted={onDeleted}
      onNotice={onNotice}
    />,
  );
  return { onClose, onDeleted, onNotice };
}

beforeEach(() => {
  deleteMock.mockReset();
});

describe('TagDeleteDialog', () => {
  it('stays shut with no tag pending', () => {
    harness({ tag: null });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('the confirm calls the mutation with the tag id, then onDeleted', async () => {
    deleteMock.mockResolvedValue({ error: undefined });
    const { onDeleted } = harness();

    await userEvent.click(screen.getByRole('button', { name: /^Delete$/ }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    expect(deleteMock).toHaveBeenCalledWith({ id: 'tag-1' });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("the server's rejection shows the reason in the dialog AND announces", async () => {
    deleteMock.mockResolvedValue({
      error: { message: 'annotation not found' },
    });
    const { onDeleted, onNotice } = harness();

    await userEvent.click(screen.getByRole('button', { name: /^Delete$/ }));

    expect(await screen.findByText('annotation not found')).toBeTruthy();
    expect(onNotice).toHaveBeenCalledWith('annotation not found');
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
