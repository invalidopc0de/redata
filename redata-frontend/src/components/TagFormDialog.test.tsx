import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TagFormDialog } from './TagFormDialog';
import type { Tag } from '@/api/tags';

// The placement form's contract (design D4/D6): the create payload carries
// the gesture's anchor, the k/v editor preserves insertion order (and
// drops never-filled rows), edit prefills, and the server's rejections
// surface verbatim in the error line AND the notice callback. The urql
// hooks are stubbed; the documents dispatch the mocks by identity.

const { createMock, updateMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  updateMock: vi.fn(),
}));

vi.mock('urql', async () => {
  const ops =
    await vi.importActual<typeof import('@/api/operations')>(
      '@/api/operations',
    );
  return {
    useMutation: (doc: unknown) => {
      if (doc === ops.createAnnotationDocument) return [null, createMock];
      if (doc === ops.updateAnnotationDocument) return [null, updateMock];
      return [null, vi.fn()];
    },
  };
});

const CHANNELS = [
  { id: 'ch-a', name: 'thrust' },
  { id: 'ch-b', name: 'ego' },
];

const EDITING: Tag = {
  id: 'tag-1',
  runId: 'run-1',
  channelId: 'ch-a',
  start: '2026-12-10T08:00:00.000000Z',
  end: '2026-12-10T08:05:00.000000Z',
  name: 'maneuver window',
  metadata: [
    { key: 'phase', value: 'climb' },
    { key: 'note', value: 'pitch program' },
  ],
  createdAt: '2026-12-10T08:00:00Z',
  updatedAt: '2026-12-10T08:00:00Z',
};

function harness(
  over: {
    editing?: Tag | null;
    anchor?: { startMs: number; endMs: number | null } | null;
    onSaved?: ReturnType<typeof vi.fn>;
    onNotice?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const onSaved = over.onSaved ?? vi.fn();
  const onNotice = over.onNotice ?? vi.fn();
  render(
    <TagFormDialog
      open
      onOpenChange={vi.fn()}
      editing={over.editing === undefined ? null : over.editing}
      anchor={over.anchor === undefined ? null : over.anchor}
      runId="run-1"
      channels={CHANNELS}
      onSaved={onSaved}
      onNotice={onNotice}
    />,
  );
  return { onSaved, onNotice };
}

beforeEach(() => {
  createMock.mockReset();
  updateMock.mockReset();
});

describe('TagFormDialog (create)', () => {
  it("carries the gesture's anchor into the create input", async () => {
    createMock.mockResolvedValue({ error: undefined });
    const { onSaved } = harness({
      anchor: { startMs: 1_000, endMs: 61_000 },
    });

    await userEvent.type(screen.getByLabelText('Name'), 'max Q');
    await userEvent.click(screen.getByRole('button', { name: 'Place tag' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    const input = createMock.mock.calls[0][0].input;
    expect(input.runId).toBe('run-1');
    expect(input.start).toBe(new Date(1_000).toISOString());
    expect(input.end).toBe(new Date(61_000).toISOString());
    expect(input.name).toBe('max Q');
    expect(input.metadata).toEqual([]);
    expect(input.channelId).toBeUndefined();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('a point anchor rides end as undefined (the span flag stays off)', async () => {
    createMock.mockResolvedValue({ error: undefined });
    harness({ anchor: { startMs: 5_000, endMs: null } });

    await userEvent.type(screen.getByLabelText('Name'), 'point');
    await userEvent.click(screen.getByRole('button', { name: 'Place tag' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0][0].input.end).toBeUndefined();
  });

  it('the k/v editor preserves insertion order and drops never-filled rows', async () => {
    createMock.mockResolvedValue({ error: undefined });
    harness({ anchor: { startMs: 1_000, endMs: null } });

    await userEvent.type(screen.getByLabelText('Name'), 'ordered');
    // Two pairs, plus a third added and left empty (dropped on submit).
    await userEvent.click(screen.getByRole('button', { name: 'Add pair' }));
    await userEvent.type(screen.getByLabelText('Metadata key 1'), 'z');
    await userEvent.type(screen.getByLabelText('Metadata value 1'), '1');
    await userEvent.click(screen.getByRole('button', { name: 'Add pair' }));
    await userEvent.type(screen.getByLabelText('Metadata key 2'), 'a');
    await userEvent.type(screen.getByLabelText('Metadata value 2'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Add pair' }));
    await userEvent.click(screen.getByRole('button', { name: 'Place tag' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0][0].input.metadata).toEqual([
      { key: 'z', value: '1' },
      { key: 'a', value: '2' },
    ]);
  });

  it('removing a pair takes it out of the payload', async () => {
    createMock.mockResolvedValue({ error: undefined });
    harness({ anchor: { startMs: 1_000, endMs: null } });

    await userEvent.type(screen.getByLabelText('Name'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Add pair' }));
    await userEvent.type(screen.getByLabelText('Metadata key 1'), 'k');
    await userEvent.type(screen.getByLabelText('Metadata value 1'), 'v');
    await userEvent.click(screen.getByRole('button', { name: 'Add pair' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove metadata pair 1' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Place tag' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    // The removed pair is gone; the never-filled third row was dropped on
    // submit — the empty set is the payload.
    expect(createMock.mock.calls[0][0].input.metadata).toEqual([]);
  });

  it("the server's rejection surfaces verbatim in the error line AND announces", async () => {
    createMock.mockResolvedValue({
      error: { message: 'tag name must not be empty' },
    });
    const { onSaved, onNotice } = harness({
      anchor: { startMs: 1_000, endMs: null },
    });

    // An empty name goes to the server (it is the validator — the form
    // does not pre-block); the rejection is the visible reason.
    await userEvent.click(screen.getByRole('button', { name: 'Place tag' }));

    expect(await screen.findByText('tag name must not be empty')).toBeTruthy();
    expect(onNotice).toHaveBeenCalledWith('tag name must not be empty');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('the channel trigger shows labels, not raw values', async () => {
    harness({ anchor: { startMs: 1_000, endMs: null } });

    // The sentinel reads as its item's text — never the raw "none".
    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('Run-level (no channel)');
    expect(trigger).not.toHaveTextContent('none');

    await userEvent.click(trigger);
    await userEvent.click(
      await screen.findByRole('option', { name: 'thrust' }),
    );
    // The pick reads as the channel's name — never the raw id.
    expect(trigger).toHaveTextContent('thrust');
    expect(trigger).not.toHaveTextContent('ch-a');
  });
});

describe('TagFormDialog (edit)', () => {
  it('prefills name and metadata, and the channel link shows disabled', async () => {
    updateMock.mockResolvedValue({ error: undefined });
    harness({ editing: EDITING });

    expect(screen.getByLabelText('Name')).toHaveValue('maneuver window');
    expect(screen.getByLabelText('Metadata key 1')).toHaveValue('phase');
    expect(screen.getByLabelText('Metadata value 2')).toHaveValue(
      'pitch program',
    );
    // The link is immutable after placement: the picker shows it,
    // disabled (design D2's update surface carries name and metadata).
    const trigger = screen.getByRole('combobox').closest('button');
    expect(trigger).toBeDisabled();
    // The disabled trigger still shows the current link's label — the
    // channel's name, never the raw id.
    expect(trigger).toHaveTextContent('thrust');
    expect(trigger).not.toHaveTextContent('ch-a');
  });

  it('submits the update with the edited fields', async () => {
    updateMock.mockResolvedValue({ error: undefined });
    const { onSaved } = harness({ editing: EDITING });

    await userEvent.clear(screen.getByLabelText('Name'));
    await userEvent.type(screen.getByLabelText('Name'), 'renamed');
    await userEvent.click(screen.getByRole('button', { name: 'Save tag' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][0]).toEqual({
      id: 'tag-1',
      name: 'renamed',
      metadata: [
        { key: 'phase', value: 'climb' },
        { key: 'note', value: 'pitch program' },
      ],
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});
