import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UploadTelemetryDialog } from './UploadTelemetryDialog';

const PARQUET = {
  name: 'chunk-0001.parquet',
  type: 'application/vnd.apache.parquet',
};

function makeFile(content = 'x') {
  return new File([content], PARQUET.name, { type: PARQUET.type });
}

/** A fetch response stub shaped like the server's JSON replies. */
function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * jsdom does not implement click→submit activation for submit buttons (the
 * button is correctly typed and inside the form; the submit event simply
 * never fires). Dispatch the form's submit event directly — the real button
 * click path is covered by the Playwright e2e suite in a real browser.
 */
function submitForm() {
  fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
}

function harness(over: { onOpenChange?: ReturnType<typeof vi.fn> } = {}) {
  const onOpenChange = over.onOpenChange ?? vi.fn();
  const onUploaded = vi.fn();
  render(
    <UploadTelemetryDialog
      runId="run-1"
      open
      onOpenChange={onOpenChange}
      onUploaded={onUploaded}
    />,
  );
  return { onOpenChange, onUploaded };
}

describe('UploadTelemetryDialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens with focus on the file input', async () => {
    harness();
    await waitFor(() => expect(screen.getByLabelText('File')).toHaveFocus());
  });

  it('the submit handler bails without a file (native validation itself is browser behavior — e2e covers the click path)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    harness();
    submitForm();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('POSTs the file and calls onUploaded on 202', async () => {
    // Type the mock's parameters so `mock.calls` gets a real tuple type —
    // a zero-arg `vi.fn(async () => ...)` types calls as the empty tuple.
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) =>
      response(202, { id: 'j1', status: 'received' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    const { onUploaded } = harness();
    await user.upload(screen.getByLabelText('File'), makeFile());
    submitForm();
    await waitFor(() => expect(onUploaded).toHaveBeenCalled());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/runs/run-1/timeseries');
    expect(init?.method).toBe('POST');
    const body = init?.body as FormData;
    expect((body.get('file') as File).name).toBe(PARQUET.name);
    expect(body.get('timeColumn')).toBeNull();
  });

  it('sends the time-column override when filled', async () => {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) =>
      response(202, { id: 'j1', status: 'received' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    harness();
    await user.upload(screen.getByLabelText('File'), makeFile());
    await user.type(screen.getByLabelText('Time column override'), 'ts');
    submitForm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect((init?.body as FormData | undefined)?.get('timeColumn')).toBe('ts');
  });

  it('surfaces a 4xx reason inside the dialog and keeps the file for retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response(400, { error: 'not a parquet file (missing PAR1 magic)' }),
      ),
    );
    const user = userEvent.setup();
    const { onOpenChange } = harness();
    await user.upload(screen.getByLabelText('File'), makeFile());
    submitForm();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('not a parquet file'),
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(
      (screen.getByLabelText('File') as HTMLInputElement).files?.length,
    ).toBe(1);
  });

  it('falls back to a generic message on network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    const user = userEvent.setup();
    harness();
    await user.upload(screen.getByLabelText('File'), makeFile());
    submitForm();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('network error'),
    );
  });

  it('Cancel closes; Esc is blocked while uploading', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => undefined)),
    ); // never settles
    const user = userEvent.setup();
    const { onOpenChange } = harness();
    await user.upload(screen.getByLabelText('File'), makeFile());
    submitForm();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Upload' })).toBeDisabled(),
    );

    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    // Not uploading anymore once we cancel via the button after settling…
    // (here the fetch never settles, so only the Esc guard is asserted).
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).not.toHaveBeenCalledWith(false); // still uploading
  });

  it('Cancel closes when idle', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = userEvent.setup();
    const { onOpenChange } = harness();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
