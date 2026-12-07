import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SnapshotStrip } from './SnapshotStrip';
import type { Snapshot } from '@/api/timeseries';

const SNAPSHOT: Snapshot = {
  code: 'abc234def',
  name: 'deck baseline',
  createdAt: '2026-12-06T10:20:30.123Z',
  from: '2026-12-01T00:00:00Z',
  to: '2026-12-01T00:09:59Z',
  buckets: 500,
  zoomFrom: null,
  zoomTo: null,
  channels: [
    {
      id: 'ch-thrust',
      name: 'thrust',
      unit: 'lbf',
      sourceColumn: 'thrust [lbf]',
      rowCount: 600,
      tsMin: '2026-12-01T00:00:00Z',
      tsMax: '2026-12-01T00:09:59Z',
      runId: 'run-1',
      runName: 'Static Fire #7',
    },
    {
      id: 'ch-ego',
      name: 'ego',
      unit: null,
      sourceColumn: 'ego',
      rowCount: 600,
      tsMin: '2026-12-01T00:00:00Z',
      tsMax: '2026-12-01T00:09:59Z',
      runId: 'run-1',
      runName: 'Static Fire #7',
    },
  ],
};

function stubClipboard(impl: () => Promise<void>) {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

function harness(over: { snapshot?: Snapshot } = {}) {
  const onRename = vi.fn().mockResolvedValue(undefined);
  const announce = vi.fn();
  render(
    <SnapshotStrip
      snapshot={over.snapshot ?? SNAPSHOT}
      onRename={onRename}
      announce={announce}
    />,
  );
  return { onRename, announce };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SnapshotStrip', () => {
  it('names the baseline: badge, name, captured stamp, channel count', () => {
    harness();
    const strip = screen.getByRole('group', { name: 'Snapshot' });
    expect(strip).toHaveTextContent('Snapshot'); // the Badge
    expect(strip).toHaveTextContent('deck baseline');
    expect(strip).toHaveTextContent('captured 2026-12-06 10:20:30 UTC');
    expect(strip).toHaveTextContent('2 channels');
  });

  it('shows "unnamed" when the snapshot has no name', () => {
    harness({ snapshot: { ...SNAPSHOT, name: null } });
    expect(screen.getByRole('group', { name: 'Snapshot' })).toHaveTextContent(
      'unnamed',
    );
  });

  it('pluralizes the channel count', () => {
    harness({
      snapshot: { ...SNAPSHOT, channels: SNAPSHOT.channels.slice(0, 1) },
    });
    expect(screen.getByRole('group', { name: 'Snapshot' })).toHaveTextContent(
      '1 channel',
    );
  });

  it('Copy link writes the absolute URL and announces the result', async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard(() => Promise.resolve());
    const { announce } = harness();
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/explore/snapshot/abc234def`,
    );
    await waitFor(() =>
      expect(announce).toHaveBeenCalledWith('Link copied to clipboard'),
    );
  });

  it('falls back to a selectable read-only field when the clipboard refuses', async () => {
    const user = userEvent.setup();
    stubClipboard(() => Promise.reject(new Error('denied')));
    const { announce } = harness();
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    const field = await screen.findByRole('textbox', {
      name: 'Snapshot link',
    });
    expect(field).toHaveValue(
      `${window.location.origin}/explore/snapshot/abc234def`,
    );
    expect(field).toHaveAttribute('readonly');
    await waitFor(() =>
      expect(announce).toHaveBeenCalledWith(
        'Copy unavailable — the snapshot link is shown in a field; select it to copy',
      ),
    );
  });

  it('rename: pencil opens a focused inline input; Enter saves', async () => {
    const user = userEvent.setup();
    const { onRename } = harness();
    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    // Focus first (D7), pre-filled with the current name.
    expect(input).toHaveFocus();
    expect(input).toHaveValue('deck baseline');

    await user.clear(input);
    await user.type(input, 'review deck v2');
    await user.keyboard('{Enter}');

    expect(onRename).toHaveBeenCalledWith('review deck v2');
    // The editor closes and focus returns to the pencil (keyboard parity).
    expect(screen.queryByRole('textbox', { name: 'Snapshot name' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Rename snapshot' }),
    ).toHaveFocus();
  });

  it('rename: Esc cancels without saving', async () => {
    const user = userEvent.setup();
    const { onRename } = harness();
    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    await user.type(input, 'throwaway');
    await user.keyboard('{Escape}');

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Snapshot name' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Snapshot' })).toHaveTextContent(
      'deck baseline',
    );
    expect(
      screen.getByRole('button', { name: 'Rename snapshot' }),
    ).toHaveFocus();
  });

  it('rename: a non-empty draft is sent trimmed', async () => {
    const user = userEvent.setup();
    const { onRename } = harness();
    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    await user.clear(input);
    await user.type(input, '  deck v3  ');
    await user.keyboard('{Enter}');

    // Whitespace is never part of a name.
    expect(onRename).toHaveBeenCalledWith('deck v3');
  });

  it('rename: an empty draft submits null — the clear-name path (CR-2-4)', async () => {
    const user = userEvent.setup();
    const { onRename } = harness();
    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    // The affordance is visible: the placeholder states what empty does
    // (the resolver rejects an empty string — null is the only way back to
    // "unnamed").
    expect(input).toHaveAttribute('placeholder', 'Empty clears the name');
    await user.clear(input);
    await user.keyboard('{Enter}');

    expect(onRename).toHaveBeenCalledWith(null);
  });

  it('rename: a blank draft also clears', async () => {
    const user = userEvent.setup();
    const { onRename } = harness();
    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });
    await user.clear(input);
    await user.type(input, '   ');
    await user.keyboard('{Enter}');

    expect(onRename).toHaveBeenCalledWith(null);
  });

  it('rename: Enter during IME composition does not submit (CR-2-6)', async () => {
    const user = userEvent.setup();
    const { onRename } = harness();
    await user.click(screen.getByRole('button', { name: 'Rename snapshot' }));
    const input = screen.getByRole('textbox', { name: 'Snapshot name' });

    // A composition-confirming Enter (isComposing) is ignored — the
    // pre-composition draft never submits, and the editor stays open.
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onRename).not.toHaveBeenCalled();
    expect(
      screen.getByRole('textbox', { name: 'Snapshot name' }),
    ).toBeInTheDocument();

    // …while a plain Enter still saves.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith('deck baseline');
  });
});
