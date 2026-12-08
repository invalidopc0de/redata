import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import RunInfo from './RunInfo';

// RunInfo's data surface: the run query (the page itself) + the jobs query
// (TelemetrySection inside it). Both mocked off the document sentinels;
// every mutation resolves successfully unless a test overrides it. The
// state factories ride vi.hoisted: the urql mock factory runs before the
// test module body (imports resolve first), so ordinary declarations are
// not yet initialized when it executes.
const mocks = vi.hoisted(() => ({
  runRefetch: vi.fn(),
  jobsRefetch: vi.fn(),
  updateRun: vi.fn(),
  deleteRun: vi.fn(),
  setProperty: vi.fn(),
  updateProperty: vi.fn(),
  deleteProperty: vi.fn(),
  runState: () => ({
    data: {
      run: {
        id: 'run-1',
        name: 'Static Fire #7',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-02T00:00:00Z',
        system: { id: 'sys-1', name: 'bench' },
        properties: [{ id: 'p-1', name: 'test-type', value: 'static' }],
      },
    },
    error: undefined,
    fetching: false,
  }),
  jobsState: () => ({
    data: { ingestJobs: [] },
    error: undefined,
    fetching: false,
  }),
}));

vi.mock('urql', () => ({
  useQuery: ({ query }: { query: { kind?: string } }) =>
    query?.kind === 'run'
      ? [mocks.runState(), mocks.runRefetch]
      : [mocks.jobsState(), mocks.jobsRefetch],
  useMutation: (doc: { kind?: string }) => {
    // urql's tuple: the CALLABLE is the second element (RunInfo destructures
    // `const [, setProperty] = useMutation(...)`), so the first slot is a
    // placeholder — returning a one-element array left the handler undefined
    // and its async TypeError swallowed.
    const fn =
      {
        updateRun: mocks.updateRun,
        deleteRun: mocks.deleteRun,
        setRunProperty: mocks.setProperty,
        updateProperty: mocks.updateProperty,
        deleteProperty: mocks.deleteProperty,
      }[doc?.kind ?? ''] ?? mocks.updateRun;
    return [null, fn];
  },
}));

vi.mock('@/api/operations', () => ({
  runQuery: { kind: 'run' },
  ingestJobsQuery: { kind: 'jobs' },
  updateRunDocument: { kind: 'updateRun' },
  deleteRunDocument: { kind: 'deleteRun' },
  setRunPropertyDocument: { kind: 'setRunProperty' },
  updateRunPropertyDocument: { kind: 'updateProperty' },
  deleteRunPropertyDocument: { kind: 'deleteProperty' },
}));

// The upload dialog is exercised by its own suite; RunInfo's tests only
// need the host page (and its query/mutation surface stays out of the way).
vi.mock('../components/UploadTelemetryDialog', () => ({
  UploadTelemetryDialog: () => null,
}));

function renderRunInfo() {
  return render(
    <MemoryRouter initialEntries={['/run/run-1']}>
      <Routes>
        <Route path="/run/:runId" element={<RunInfo />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of [
    mocks.updateRun,
    mocks.deleteRun,
    mocks.setProperty,
    mocks.updateProperty,
    mocks.deleteProperty,
  ]) {
    fn.mockResolvedValue({ data: {}, error: undefined });
  }
});

describe('RunInfo header actions', () => {
  it('puts the Explore jump at the top of the page, not in the section', () => {
    renderRunInfo();
    // Moved here from the Telemetry section's bottom (Mark's demo pass):
    // exactly ONE jump link, in the header action row — it precedes the
    // Properties heading in document order.
    const links = screen.getAllByRole('link', { name: /Explore channels/ });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('/explore?run=run-1');
    const heading = screen.getByRole('heading', { name: 'Properties' });
    expect(
      links[0].compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Sanity: the properties table renders from the run query.
    expect(screen.getByText('test-type')).toBeTruthy();
    expect(screen.getByText('static')).toBeTruthy();
  });
});

describe('RunInfo add property', () => {
  it('the button opens the dialog and a successful save closes it + refetches', async () => {
    const user = userEvent.setup();
    renderRunInfo();

    // The always-on "Set a property" card is gone (Mark's demo pass)…
    expect(screen.queryByText('Set a property')).toBeNull();
    await user.click(
      screen.getByRole('button', { name: 'Add property' }),
    );

    const dialog = await screen.findByRole('dialog', { name: 'Add property' });
    await user.type(within(dialog).getByLabelText('Name'), 'test-type');
    await user.type(within(dialog).getByLabelText('Value'), 'hot');
    // jsdom does not activate submit buttons on click (the documented
    // quirk — same as RunSelectorDialog's tests): submit the form directly.
    fireEvent.submit(dialog.querySelector('form')!);

    await waitFor(() =>
      expect(mocks.setProperty).toHaveBeenCalledWith({
        input: { runId: 'run-1', name: 'test-type', value: 'hot' },
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Add property' }),
      ).toBeNull(),
    );
    expect(mocks.runRefetch).toHaveBeenCalled();
  });

  it('a failed save surfaces INSIDE the dialog and keeps it open', async () => {
    const user = userEvent.setup();
    mocks.setProperty.mockResolvedValue({
      data: {},
      error: new Error('property name taken'),
    });
    renderRunInfo();
    await user.click(screen.getByRole('button', { name: 'Add property' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add property' });
    await user.type(within(dialog).getByLabelText('Name'), 'test-type');
    fireEvent.submit(dialog.querySelector('form')!);

    expect(
      await within(dialog).findByRole('alert'),
    ).toHaveTextContent('property name taken');
    // Still open, values kept for a corrected retry…
    expect(
      screen.getByRole('dialog', { name: 'Add property' }),
    ).toBeTruthy();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('test-type');
    // …and NOT the page-level action error (hidden behind the overlay).
    expect(mocks.runRefetch).not.toHaveBeenCalled();
  });
});
