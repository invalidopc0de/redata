import { test, expect, type Browser, type BrowserContext } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as http from 'node:http';
import {
  AUTH_STATE,
  COPILOT,
  createRun,
  deleteRunById,
  expectNoViolations,
  gql,
  uniqueName,
} from './helpers';

// The artifacts slice's journeys (artifacts design D1-D5, D8): the REST
// round trip (upload → GraphQL list → download byte-equal with the
// stored sha256), the over-cap refusal with its reason verbatim (D5),
// the role gates (D3: upload editor-or-admin, delete uploader-or-admin,
// download open past the wall), and the wall on every artifact endpoint.
//
// The suite talks to the REST surface through request contexts (the
// frontend section's pins live in run-browser.spec.ts); the copilot
// session comes from a real browser sign-in, the same way auth.spec.ts
// drives it.

test.describe.configure({ timeout: 180_000 });

const baseURL = process.env.REDATA_E2E_BASE_URL ?? 'http://localhost:8080';
const apiOrigin = new URL(baseURL);

const ANONYMOUS = { cookies: [], origins: [] };

/** The pilot session cookie for raw-socket requests (the over-cap pin
 * declares a Content-Length the server must refuse before reading). */
async function pilotCookie(): Promise<string> {
  const state = JSON.parse(
    await readFile(AUTH_STATE, 'utf8'),
  ) as { cookies: { name: string; value: string }[] };
  const cookie = state.cookies.find((c) => c.name === 'redata_session');
  if (!cookie) throw new Error('no pilot session cookie in the auth state');
  return `redata_session=${cookie.value}`;
}

/** A browser context carrying a second user's session: the browser signs
 * in through the real IdP handoff (auth.spec.ts's login path), and the
 * context's request API rides the session from there. */
async function loginContext(
  browser: Browser,
  user: { username: string; password: string },
): Promise<BrowserContext> {
  const context = await browser.newContext({ storageState: ANONYMOUS });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.fill('#username', user.username);
  await page.fill('#password', user.password);
  await page.click('#kc-login');
  await expect
    .poll(async () => (await context.cookies()).some((c) => c.name === 'redata_session'))
    .toBe(true);
  return context;
}

const REPORT = 'flight report rev 6: thrust nominal through MECO.\n';

test.describe('artifacts', () => {
  let run: { id: string; name: string };

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: AUTH_STATE,
    });
    try {
      const name = uniqueName('e2e artifacts');
      const id = await createRun(api, name);
      run = { id, name };
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: AUTH_STATE,
    });
    try {
      if (run) await deleteRunById(api, run.id);
    } finally {
      await api.dispose();
    }
  });

  test('upload lists and downloads byte-equal with the stored sha256', async ({
    page,
  }) => {
    const content = Buffer.from(REPORT, 'utf8');
    const res = await page.request.post(`/api/v1/artifacts/${run.id}`, {
      multipart: {
        file: { name: 'report.txt', mimeType: 'text/plain', buffer: content },
      },
    });
    expect(res.status()).toBe(201);
    const uploaded = (await res.json()) as {
      id: string;
      name: string;
      sizeBytes: number;
      sha256: string;
      contentType: string | null;
      uploadedBy: string;
      uploadedAt: string;
    };
    expect(uploaded.name).toBe('report.txt');
    expect(uploaded.sizeBytes).toBe(content.length);
    expect(uploaded.sha256).toBe(createHash('sha256').update(content).digest('hex'));

    // The list query carries the row (the section's data source).
    const data = await gql<{
      artifacts: {
        id: string;
        name: string;
        sizeBytes: number;
        sha256: string;
        contentType: string | null;
        uploadedBy: string;
        uploadedAt: string;
      }[];
    }>(
      page.request,
      'query($runId: ID!) { artifacts(runId: $runId) { id name sizeBytes sha256 contentType uploadedBy uploadedAt } }',
      { runId: run.id },
    );
    const listed = data.artifacts.find((a) => a.id === uploaded.id);
    expect(listed).toBeTruthy();
    expect(listed!.name).toBe('report.txt');
    expect(listed!.sha256).toBe(uploaded.sha256);
    expect(listed!.uploadedBy).toBe(uploaded.uploadedBy);

    // The download is the same bytes, with the original filename.
    const dl = await page.request.get(`/api/v1/artifacts/${uploaded.id}`);
    expect(dl.status()).toBe(200);
    const bytes = await dl.body();
    expect(Buffer.from(bytes).equals(content)).toBe(true);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(uploaded.sha256);
    expect(dl.headers()['content-disposition']).toContain('report.txt');
    expect(dl.headers()['content-type']).toBe('text/plain');

    // An unknown id is a loud 404, and an unknown run is too.
    const missing = await page.request.get(
      `/api/v1/artifacts/00000000-0000-0000-0000-000000000000`,
    );
    expect(missing.status()).toBe(404);
    const unknownRun = await gql<{ artifacts: unknown[] }>(
      page.request,
      'query($runId: ID!) { artifacts(runId: $runId) { id } }',
      { runId: '00000000-0000-0000-0000-000000000000' },
    ).catch((err: Error) => {
      expect(err.message).toContain('run not found');
      return { artifacts: [] };
    });
    expect(unknownRun.artifacts).toEqual([]);
  });

  test('an over-cap upload is refused before the body is buffered', async () => {
    // The declared Content-Length is over the cap (512 MB by default):
    // the server must answer 413 with its reason verbatim (D5) without
    // reading the body — so the request ends without sending it.
    const cookie = await pilotCookie();
    const result = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const req = http.request(
          {
            host: apiOrigin.hostname,
            port: apiOrigin.port || '80',
            method: 'POST',
            path: `/api/v1/artifacts/${run.id}`,
            headers: {
              cookie,
              'content-type': 'multipart/form-data; boundary=e2e',
              'content-length': String(600 * 1024 * 1024),
            },
          },
          (res) => {
            let body = '';
            res.on('data', (chunk) => (body += chunk));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.on('error', () => {
          // The server closes after answering; the response still
          // resolved above in the happy path.
        });
        req.setTimeout(15_000, () => reject(new Error('over-cap request timed out')));
        req.end();
      },
    );
    expect(result.status).toBe(413);
    const body = JSON.parse(result.body) as { error: string };
    expect(body.error).toMatch(/^upload exceeds \d+ bytes$/);
  });

  test('a viewer cannot upload; the reason surfaces verbatim', async ({
    browser,
  }) => {
    const context = await loginContext(browser, COPILOT);
    try {
      const res = await context.request.post(`/api/v1/artifacts/${run.id}`, {
        multipart: {
          file: {
            name: 'viewer-attempt.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from(REPORT, 'utf8'),
          },
        },
      });
      expect(res.status()).toBe(403);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain('uploader tier');
    } finally {
      await context.close();
    }
  });

  test('delete is uploader-or-admin; the uploader can', async ({
    browser,
    page,
  }) => {
    const res = await page.request.post(`/api/v1/artifacts/${run.id}`, {
      multipart: {
        file: { name: 'to-delete.txt', mimeType: 'text/plain', buffer: Buffer.from(REPORT, 'utf8') },
      },
    });
    expect(res.status()).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const context = await loginContext(browser, COPILOT);
    try {
      const denied = await context.request.delete(`/api/v1/artifacts/${id}`);
      expect(denied.status()).toBe(403);
      const body = (await denied.json()) as { error: string };
      expect(body.error).toContain('uploader');
    } finally {
      await context.close();
    }

    // The uploader (pilot, the instance admin here) deletes: 204, and
    // the list no longer carries the row.
    const deleted = await page.request.delete(`/api/v1/artifacts/${id}`);
    expect(deleted.status()).toBe(204);
    const data = await gql<{ artifacts: { id: string }[] }>(
      page.request,
      'query($runId: ID!) { artifacts(runId: $runId) { id } }',
      { runId: run.id },
    );
    expect(data.artifacts.some((a) => a.id === id)).toBe(false);
  });

  test('the wall refuses anonymous calls on every artifact endpoint', async ({
    playwright,
  }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: ANONYMOUS,
    });
    try {
      const upload = await api.post('/api/v1/artifacts/x', {
        multipart: { file: { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') } },
      });
      expect(upload.status()).toBe(401);
      const download = await api.get('/api/v1/artifacts/y');
      expect(download.status()).toBe(401);
      const del = await api.delete('/api/v1/artifacts/y');
      expect(del.status()).toBe(401);
      const query = await api.post('/query', {
        data: {
          query: 'query($runId: ID!) { artifacts(runId: $runId) { id } }',
          variables: { runId: '00000000-0000-0000-0000-000000000000' },
        },
      });
      expect(query.status()).toBe(401);
    } finally {
      await api.dispose();
    }
  });
});

// The section's own pins (artifacts design D7 — the mockup's shape in
// the run details pane, after Telemetry): the header count, the empty
// state, the rows with the uploader resolved to an email, the download
// link, the drop zone, and axe on the surface.
test.describe('artifacts section', () => {
  let run: { id: string; name: string };

  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: AUTH_STATE,
    });
    try {
      const name = uniqueName('e2e artifacts section');
      const id = await createRun(api, name);
      run = { id, name };
    } finally {
      await api.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL,
      storageState: AUTH_STATE,
    });
    try {
      if (run) await deleteRunById(api, run.id);
    } finally {
      await api.dispose();
    }
  });

  test('the section shows its rows, hint, and drop zone; an upload lands a row', async ({
    page,
  }) => {
    await page.goto(`/run/${run.id}`);
    const section = page.getByRole('region', { name: 'Artifacts' });
    await expect(section).toBeVisible();

    // The empty state names what artifacts are for; the hint and the
    // drop zone sit beside the Upload button.
    await expect(
      section.getByText(
        'No artifacts yet — upload reports, videos, or test data to keep them with the run.',
      ),
    ).toBeVisible();
    await expect(
      section.getByText(
        'report files, videos, test data — raw files kept with the run',
      ),
    ).toBeVisible();
    await expect(
      section.getByRole('region', { name: 'Artifact drop zone' }),
    ).toBeVisible();

    // Upload through the section's button: the picker is the keyboard
    // path the drop zone stands beside.
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      section.getByRole('button', { name: 'Upload artifact' }).click(),
    ]);
    await chooser.setFiles({
      name: 'section-pin.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('section pin\n'),
    });

    // The row lands with the mockup's anatomy: name, size, uploader
    // email, download link; the header carries the count and total.
    const row = section.getByRole('listitem').filter({ hasText: 'section-pin.txt' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('12 B');
    await expect(row).toContainText('pilot@redata.example');
    await expect(row.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      /\/api\/v1\/artifacts\//,
    );
    await expect(section.getByText('1 file · 12 B')).toBeVisible();

    await expectNoViolations(page, 'artifacts section');
  });
});
