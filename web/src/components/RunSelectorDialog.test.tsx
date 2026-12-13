import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  RunSelectorDialog,
  type RunDetails,
  type RunOption,
} from './RunSelectorDialog';

const RUNS: RunOption[] = [
  { id: 'r1', name: 'Static Fire #7', systemName: 'Test Stand' },
  { id: 'r2', name: 'Hot Fire #12', systemName: 'Test Stand' },
  { id: 'r3', name: 'Wind Tunnel A', systemName: null },
  { id: 'r4', name: 'Bench Loop', systemName: 'Bench' },
];

const DETAILS: Record<string, RunDetails> = {
  r1: {
    started: '2026-11-30T09:12:00Z',
    updated: '2026-11-30T09:40:00Z',
    systemName: 'Test Stand',
    properties: [{ name: 'config', value: '0x2034243' }],
    streams: 1,
    channels: 14,
  },
  r2: {
    started: '2026-12-01T16:40:00Z',
    updated: '2026-12-01T17:02:00Z',
    systemName: 'Test Stand',
    properties: [],
    streams: 3,
    channels: 42,
  },
};

function harness(
  over: {
    scopedRunIds?: string[];
    runs?: RunOption[];
    onAdd?: ReturnType<typeof vi.fn>;
    onOpenChange?: ReturnType<typeof vi.fn>;
    loadDetails?: (runId: string) => Promise<RunDetails | null>;
  } = {},
) {
  const onAdd = over.onAdd ?? vi.fn();
  const onOpenChange = over.onOpenChange ?? vi.fn();
  const utils = render(
    <RunSelectorDialog
      open
      onOpenChange={onOpenChange}
      runs={over.runs ?? RUNS}
      scopedRunIds={over.scopedRunIds ?? []}
      onAdd={onAdd}
      loadDetails={over.loadDetails}
    />,
  );
  return { ...utils, onAdd, onOpenChange };
}

const resolvingDetails = (id: string) =>
  Promise.resolve(DETAILS[id] ?? null);

/**
 * jsdom does not implement click→submit activation for submit buttons (the
 * UploadTelemetryDialog test documents the same quirk): dispatch the form's
 * submit event directly — the real click path is covered by Playwright e2e.
 */
function submitForm() {
  fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
}

describe('RunSelectorDialog', () => {
  it('opens with focus on the search field', async () => {
    harness();
    await waitFor(() =>
      expect(screen.getByLabelText('Search runs')).toHaveFocus(),
    );
  });

  it('groups runs by system with the no-system group last', () => {
    harness();
    // Group order: named systems alpha (Bench < Test Stand), '' last.
    const disclosures = screen
      .getAllByRole('button', { expanded: true })
      .filter((b) => /Bench|Test Stand|No system/.test(b.textContent ?? ''));
    expect(disclosures.map((b) => b.textContent)).toEqual([
      'Bench1',
      'Test Stand2',
      'No system1',
    ]);
    expect(
      screen.getByRole('checkbox', { name: 'Bench Loop' }),
    ).toBeTruthy();
  });

  it('collapses and re-expands a system group', async () => {
    const user = userEvent.setup();
    harness();
    const bench = screen.getByRole('button', { name: /^Bench/ });
    expect(bench.getAttribute('aria-expanded')).toBe('true');
    await user.click(bench);
    expect(bench.getAttribute('aria-expanded')).toBe('false');
    // The collapsed group's runs leave the accessibility tree.
    expect(
      screen.queryByRole('checkbox', { name: 'Bench Loop' }),
    ).toBeNull();
    await user.click(bench);
    expect(
      screen.getByRole('checkbox', { name: 'Bench Loop' }),
    ).toBeTruthy();
  });

  it('filters by run name and by system name', async () => {
    const user = userEvent.setup();
    harness();
    await user.type(screen.getByLabelText('Search runs'), 'fire');
    expect(
      screen.getByRole('checkbox', { name: 'Static Fire #7' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('checkbox', { name: 'Hot Fire #12' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('checkbox', { name: 'Bench Loop' }),
    ).toBeNull();

    // A system-name match shows every run under that system.
    await user.clear(screen.getByLabelText('Search runs'));
    await user.type(screen.getByLabelText('Search runs'), 'test stand');
    expect(
      screen.getByRole('checkbox', { name: 'Static Fire #7' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('checkbox', { name: 'Hot Fire #12' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('checkbox', { name: 'Bench Loop' }),
    ).toBeNull();
  });

  it('forces groups open while filtering', async () => {
    const user = userEvent.setup();
    harness();
    await user.click(screen.getByRole('button', { name: /^Bench/ }));
    expect(
      screen.queryByRole('checkbox', { name: 'Bench Loop' }),
    ).toBeNull();
    await user.type(screen.getByLabelText('Search runs'), 'bench');
    expect(
      screen.getByRole('checkbox', { name: 'Bench Loop' }),
    ).toBeTruthy();
  });

  it('shows in-scope runs as Added and disabled', () => {
    harness({ scopedRunIds: ['r1'] });
    expect(
      screen.getByRole('checkbox', { name: /Static Fire #7/ }),
    ).toBeDisabled();
    expect(screen.getAllByText('Added').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole('checkbox', { name: 'Hot Fire #12' }),
    ).not.toBeDisabled();
  });

  it('adds the selection and closes', async () => {
    const user = userEvent.setup();
    const { onAdd, onOpenChange } = harness();
    await user.click(screen.getByRole('checkbox', { name: 'Hot Fire #12' }));
    const add = screen.getByRole('button', { name: 'Add 1 run' });
    expect(add).toBeEnabled();
    submitForm();
    expect(onAdd).toHaveBeenCalledWith(['r2']);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('multi-select counts and commits every id', async () => {
    const user = userEvent.setup();
    const { onAdd } = harness();
    await user.click(screen.getByRole('checkbox', { name: 'Static Fire #7' }));
    await user.click(screen.getByRole('checkbox', { name: 'Bench Loop' }));
    expect(
      screen.getByRole('button', { name: 'Add 2 runs' }),
    ).toBeEnabled();
    submitForm();
    expect([...(onAdd.mock.calls[0][0] as string[])].sort()).toEqual([
      'r1',
      'r4',
    ]);
  });

  it('submit without a selection is a no-op (the button is disabled)', () => {
    const { onAdd } = harness();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    submitForm();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('says so when there are no runs at all', () => {
    harness({ runs: [] });
    expect(screen.getByText('No runs available.')).toBeTruthy();
  });

  it('says so when nothing matches the search', async () => {
    const user = userEvent.setup();
    harness();
    await user.type(screen.getByLabelText('Search runs'), 'zzz');
    expect(screen.getByText('No runs match the search.')).toBeTruthy();
  });

  it('previews a run on row click: started, system, tags, contents', async () => {
    const user = userEvent.setup();
    harness({ loadDetails: resolvingDetails });
    expect(
      screen.getByText('Select a run to see its details.'),
    ).toBeTruthy();

    await user.click(screen.getByText('Static Fire #7'));
    // The dl's dt/dd pairs carry the facts.
    await waitFor(() =>
      expect(screen.getByText('config = 0x2034243')).toBeTruthy(),
    );
    expect(screen.getByText('1 stream · 14 channels')).toBeTruthy();
    expect(
      within(screen.getByText('System').parentElement!).getByText(
        'Test Stand',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('Started').parentElement?.textContent,
    ).toContain('2026');
  });

  it('previews on checkbox focus (keyboard parity)', async () => {
    harness({ loadDetails: resolvingDetails });
    // r4 has no fixture details — the loader resolves null → error state.
    screen.getByRole('checkbox', { name: 'Bench Loop' }).focus();
    await waitFor(() =>
      expect(
        screen.getByText('Could not load details for this run.'),
      ).toBeTruthy(),
    );
  });

  it('shows a no-op note when previewing an in-scope run', async () => {
    const user = userEvent.setup();
    harness({ scopedRunIds: ['r1'], loadDetails: resolvingDetails });
    await user.click(screen.getByText('Static Fire #7'));
    await waitFor(() =>
      expect(
        screen.getByText('Already in scope — adding is a no-op.'),
      ).toBeTruthy(),
    );
  });

  it('degrades gracefully without a details loader', async () => {
    const user = userEvent.setup();
    harness();
    await user.click(screen.getByText('Hot Fire #12'));
    expect(screen.getByText('Details are unavailable.')).toBeTruthy();
  });

  it('drops the landing of a superseded preview', async () => {
    const user = userEvent.setup();
    let resolveR1: (d: RunDetails | null) => void = () => {};
    const loadDetails = vi.fn((id: string) => {
      if (id === 'r1') {
        return new Promise<RunDetails | null>((res) => {
          resolveR1 = res;
        });
      }
      return Promise.resolve(DETAILS[id] ?? null);
    });
    harness({ loadDetails });
    await user.click(screen.getByText('Static Fire #7')); // r1: slow
    await user.click(screen.getByText('Hot Fire #12')); // r2: fast
    await waitFor(() =>
      expect(screen.getByText('3 streams · 42 channels')).toBeTruthy(),
    );
    // r1 lands late — its facts must NOT replace r2's.
    resolveR1(DETAILS.r1);
    await waitFor(() =>
      expect(screen.getByText('3 streams · 42 channels')).toBeTruthy(),
    );
    expect(screen.queryByText('1 stream · 14 channels')).toBeNull();
  });

  it('clears the selection when the dialog closes and reopens', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onAdd = vi.fn();
    const props = {
      onOpenChange,
      runs: RUNS,
      scopedRunIds: [] as string[],
      onAdd,
    };
    const { rerender } = render(<RunSelectorDialog open {...props} />);
    await user.click(screen.getByRole('checkbox', { name: 'Hot Fire #12' }));
    expect(
      screen.getByRole('button', { name: 'Add 1 run' }),
    ).toBeEnabled();

    rerender(<RunSelectorDialog open={false} {...props} />);
    rerender(<RunSelectorDialog open {...props} />);
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
  });
});
