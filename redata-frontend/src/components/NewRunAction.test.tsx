import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NewRunAction } from './NewRunAction';

// The New Run action's system picker: the kit's Select resolves the
// trigger's label from the value (children mode keeps no label registry),
// so the sentinel and the picks read as their labels, never the raw
// values. The urql hooks are stubbed; the documents dispatch by identity.

const { systemsState, createRunMock } = vi.hoisted(() => ({
  systemsState: {
    current: {
      data: {
        systems: [{ id: 'sys-1', name: 'pathfinder', groupId: null }],
      },
      fetching: false,
    } as unknown,
  },
  createRunMock: vi.fn(),
}));

vi.mock('urql', async () => {
  const ops =
    await vi.importActual<typeof import('@/api/operations')>(
      '@/api/operations',
    );
  return {
    useQuery: ({ query }: { query: unknown }) => {
      if (query === ops.systemsQuery) return [systemsState.current, vi.fn()];
      return [{ data: undefined, error: undefined, fetching: false }, vi.fn()];
    },
    useMutation: (doc: unknown) => {
      if (doc === ops.createRunDocument) return [null, createRunMock];
      return [null, vi.fn()];
    },
  };
});

beforeEach(() => {
  createRunMock.mockReset();
  createRunMock.mockResolvedValue({ error: undefined });
});

describe('NewRunAction', () => {
  it('the system trigger shows labels, not raw values', async () => {
    const user = userEvent.setup();
    render(<NewRunAction />);
    await user.click(screen.getByRole('button', { name: 'New Run' }));

    // The sentinel reads as its item's text — never the raw "none".
    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('No system');
    expect(trigger).not.toHaveTextContent('none');

    await user.click(trigger);
    await user.click(
      await screen.findByRole('option', { name: 'pathfinder' }),
    );
    // The pick reads as the system's name — never the raw id.
    expect(trigger).toHaveTextContent('pathfinder');
    expect(trigger).not.toHaveTextContent('sys-1');
  });

  it('the picked system rides the create payload', async () => {
    const user = userEvent.setup();
    render(<NewRunAction />);
    await user.click(screen.getByRole('button', { name: 'New Run' }));
    await user.type(screen.getByLabelText('Name'), 'static fire #1');
    const trigger = screen.getByRole('combobox');
    await user.click(trigger);
    await user.click(
      await screen.findByRole('option', { name: 'pathfinder' }),
    );
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createRunMock).toHaveBeenCalledTimes(1));
    expect(createRunMock).toHaveBeenCalledWith({
      input: { name: 'static fire #1', systemId: 'sys-1' },
    });
  });

  it('the sentinel pick submits without a system', async () => {
    const user = userEvent.setup();
    render(<NewRunAction />);
    await user.click(screen.getByRole('button', { name: 'New Run' }));
    await user.type(screen.getByLabelText('Name'), 'loose run');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createRunMock).toHaveBeenCalledTimes(1));
    expect(createRunMock).toHaveBeenCalledWith({
      input: { name: 'loose run', systemId: undefined },
    });
  });
});
