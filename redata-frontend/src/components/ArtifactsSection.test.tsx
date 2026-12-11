import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ArtifactsSection } from './ArtifactsSection';

// The section's data source is urql's useQuery (the artifacts list and
// the users list behind the uploader column), and its upload rides a raw
// XMLHttpRequest — the transport the progress channel lives on. Both are
// mocked here: the queries per document, XHR with a hand-driven fake so
// the progress, cancel, and refusal paths run deterministically.
const mocks = vi.hoisted(() => ({
  artifactsDoc: { kind: 'artifacts' },
  usersDoc: { kind: 'users' },
  refetch: vi.fn(),
  artifactsState: null as unknown,
  usersState: null as unknown,
}));

vi.mock('urql', () => ({
  useQuery: ({ query }: { query: unknown }) =>
    query === mocks.artifactsDoc
      ? [mocks.artifactsState, mocks.refetch]
      : [mocks.usersState, mocks.refetch],
}));

vi.mock('@/api/operations', () => ({
  artifactsQuery: mocks.artifactsDoc,
  usersQuery: mocks.usersDoc,
}));

/** The XHR fake: records the open, hands the test the instance to drive. */
class FakeXHR {
  static opened: { method: string; url: string }[] = [];
  static last: FakeXHR | null = null;
  upload: { onprogress: ((event: { loaded: number }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  aborted = false;
  open(method: string, url: string) {
    FakeXHR.opened.push({ method, url });
  }
  send(_body: FormData) {
    FakeXHR.last = this;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
}

function artifact(over: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    name: 'report.txt',
    sizeBytes: 2048,
    sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    contentType: 'text/plain',
    uploadedBy: 'subj-1',
    uploadedAt: '2026-12-12T09:14:05.123456Z',
    ...over,
  };
}

function goodArtifacts(artifacts: unknown[]) {
  return { data: { artifacts }, error: undefined, fetching: false };
}

const goodUsers = {
  data: {
    users: [
      { subject: 'subj-1', email: 'pilot@redata.example', name: 'Pilot reData' },
    ],
  },
  error: undefined,
  fetching: false,
};

beforeEach(() => {
  mocks.refetch.mockClear();
  mocks.artifactsState = goodArtifacts([]);
  mocks.usersState = goodUsers;
  FakeXHR.opened = [];
  FakeXHR.last = null;
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function fileInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input[type="file"]');
  if (!input) throw new Error('no file input rendered');
  return input as HTMLInputElement;
}

describe('ArtifactsSection', () => {
  it('renders the header count, the rows, and the uploader email', () => {
    mocks.artifactsState = goodArtifacts([
      artifact(),
      artifact({
        id: 'a2',
        name: 'hitl-window.csv',
        sizeBytes: 13421772,
        contentType: 'text/csv',
      }),
    ]);
    const view = render(<ArtifactsSection runId="run-1" />);

    expect(screen.getByRole('heading', { name: 'Artifacts' })).toBeTruthy();
    expect(view.container.textContent).toContain('2 files · 12.8 MB');
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('report.txt');
    expect(rows[0]!.textContent).toContain('2.0 KB');
    expect(rows[0]!.textContent).toContain('2026-12-12 09:14 UTC');
    expect(rows[0]!.textContent).toContain('pilot@redata.example');
    expect(rows[1]!.textContent).toContain('hitl-window.csv');
    // The download rides the REST surface with the original filename.
    const download = within(rows[0]!).getByRole('link', { name: 'Download' });
    expect(download.getAttribute('href')).toBe('/api/v1/artifacts/a1');
    expect(download.getAttribute('download')).toBe('report.txt');
  });

  it('names what artifacts are for when the run has none', () => {
    render(<ArtifactsSection runId="run-1" />);
    expect(
      screen.getByText(
        'No artifacts yet — upload reports, videos, or test data to keep them with the run.',
      ),
    ).toBeTruthy();
  });

  it('uploads through the picker with progress, and cancel aborts', async () => {
    const user = userEvent.setup();
    const view = render(<ArtifactsSection runId="run-1" />);
    const file = new File([new Uint8Array(2048)], 'report.txt', {
      type: 'text/plain',
    });

    fireEvent.change(fileInput(view.container), { target: { files: [file] } });
    expect(FakeXHR.opened).toEqual([
      { method: 'POST', url: '/api/v1/artifacts/run-1' },
    ]);
    const xhr = FakeXHR.last!;

    act(() => {
      xhr.upload.onprogress?.({ loaded: 1024 });
    });
    expect(
      screen.getByText('uploading… 1.0 KB of 2.0 KB · 50%'),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(xhr.aborted).toBe(true);
    expect(screen.queryByText(/uploading…/)).toBeNull();
  });

  it('a 201 drops the in-flight row and refetches the list', () => {
    const view = render(<ArtifactsSection runId="run-1" />);
    fireEvent.change(fileInput(view.container), {
      target: {
        files: [new File([new Uint8Array(4)], 'tiny.txt', { type: 'text/plain' })],
      },
    });
    const xhr = FakeXHR.last!;
    xhr.status = 201;
    xhr.responseText = JSON.stringify({ id: 'a9' });
    act(() => {
      xhr.onload?.();
    });
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/uploading…/)).toBeNull();
  });

  it('a refusal shows the server reason verbatim in the row', async () => {
    const user = userEvent.setup();
    const view = render(<ArtifactsSection runId="run-1" />);
    fireEvent.change(fileInput(view.container), {
      target: {
        files: [new File([new Uint8Array(4096)], 'big.bin', { type: 'application/octet-stream' })],
      },
    });
    const xhr = FakeXHR.last!;
    xhr.status = 413;
    xhr.responseText = JSON.stringify({ error: 'upload exceeds 16 bytes' });
    act(() => {
      xhr.onload?.();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('upload exceeds 16 bytes');

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('labels the drop zone as a region and the progress as a status', () => {
    const view = render(<ArtifactsSection runId="run-1" />);
    expect(
      screen.getByRole('region', { name: 'Artifact drop zone' }),
    ).toBeTruthy();
    fireEvent.change(fileInput(view.container), {
      target: {
        files: [new File([new Uint8Array(8)], 'small.txt', { type: 'text/plain' })],
      },
    });
    expect(screen.getByRole('status')).toBeTruthy();
  });
});
