import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { searchJobs } from '../src/jobpond/client';

/**
 * Security regression tests for issue #25 — three boundary-validation gaps.
 *
 * security-1: JobPond client must enforce http(s) job URLs, and the apply
 *             agent must re-validate before loadURL.
 * security-2: jobs:approve must validate renderer-supplied payloads (required
 *             string fields, http(s) url) and persist only known fields.
 * security-3: the main window must have window-open / will-navigate guards.
 */

/** Minimal fetch stub returning a canned JobPond response. */
function fakeFetch(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })) as unknown as typeof fetch;
}

const BASE = 'https://jobpond.example.com';

function jobResponse(url: string): unknown {
  return {
    jobs: [
      {
        id: 'j1',
        title: 'Engineer',
        company: 'Acme',
        location: 'Remote',
        url,
        source: 'greenhouse',
        description: 'do things'
      }
    ]
  };
}

describe('security-1: job URL scheme validation at the client boundary', () => {
  it.each([
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'chrome://settings',
    'javascript:alert(1)',
    'file://C:/Windows/system32/config'
  ])('rejects non-http(s) job url %s', async (url) => {
    await expect(searchJobs(BASE, {}, fakeFetch(jobResponse(url)))).rejects.toThrow(
      /http\(s\)|url/i
    );
  });

  it('accepts http and https job urls', async () => {
    await expect(
      searchJobs(BASE, {}, fakeFetch(jobResponse('https://boards.greenhouse.io/acme/jobs/1')))
    ).resolves.toBeTruthy();
    await expect(
      searchJobs(BASE, {}, fakeFetch(jobResponse('http://127.0.0.1:8787/ats/j1')))
    ).resolves.toBeTruthy();
  });

  it('the apply agent validates the url before win.loadURL (defense in depth)', () => {
    const src = readFileSync(
      join(__dirname, '..', 'src', 'main', 'apply-agent.ts'),
      'utf8'
    );
    // the loadURL call site must be guarded by an http(s) scheme check
    expect(src).toMatch(/assertHttpUrl|isHttpUrl|validateJobUrl/);
    expect(src).toMatch(/loadURL/);
  });

  it('exports a reusable http(s) URL validator used at both boundaries', async () => {
    const mod = await import('../src/jobpond/client');
    expect(typeof (mod as { assertHttpUrl?: unknown }).assertHttpUrl).toBe('function');
    expect(() => (mod as { assertHttpUrl: (u: string) => void }).assertHttpUrl('file:///x')).toThrow();
    expect(() =>
      (mod as { assertHttpUrl: (u: string) => void }).assertHttpUrl('https://ok.example.com/j')
    ).not.toThrow();
  });
});

describe('security-3: main window navigation guards', () => {
  it('setWindowOpenHandler denies and will-navigate blocks foreign origins', async () => {
    const { installMainWindowNavGuards } = await import('../src/main/window-guards');
    const openUrls: string[] = [];
    const navEvents: string[] = [];
    const fakeWebContents = {
      setWindowOpenHandler: (handler: (d: { url: string }) => { action: string }) => {
        openUrls.push(handler({ url: 'https://evil.example.com' }).action);
      },
      on: (channel: string, listener: (e: { preventDefault(): void }, url: string) => void) => {
        if (channel === 'will-navigate') {
          const prevented: string[] = [];
          const e = { preventDefault: () => prevented.push(channel) };
          listener(e, 'https://evil.example.com/page');
          navEvents.push(...prevented);
        }
      }
    };
    installMainWindowNavGuards(fakeWebContents);
    expect(openUrls).toEqual(['deny']);
    expect(navEvents).toEqual(['will-navigate']);
  });

  it('will-navigate allows the app origin when a dev server is configured', async () => {
    process.env.VITE_DEV_SERVER_URL = 'http://localhost:5173';
    try {
      const { installMainWindowNavGuards } = await import('../src/main/window-guards');
      let prevented = false;
      const fakeWebContents = {
        setWindowOpenHandler: () => {},
        on: (channel: string, listener: (e: { preventDefault(): void }, url: string) => void) => {
          if (channel === 'will-navigate') {
            listener({ preventDefault: () => (prevented = true) }, 'http://localhost:5173/chat');
          }
        }
      };
      installMainWindowNavGuards(fakeWebContents);
      expect(prevented).toBe(false);
    } finally {
      delete process.env.VITE_DEV_SERVER_URL;
    }
  });

  it('isAppOrigin: file URLs allowed; garbage rejected', async () => {
    const { isAppOrigin } = await import('../src/main/window-guards');
    expect(isAppOrigin('file:///C:/app/index.html')).toBe(true);
    expect(isAppOrigin('not a url')).toBe(false);
  });

  it('main index wires installMainWindowNavGuards to the main window', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    expect(src).toContain('installMainWindowNavGuards');
  });
});

describe('security-2: jobs:approve validates renderer payloads', () => {
  it('ApprovalStore.approve rejects payloads without required string fields', async () => {
    const { ApprovalStore } = await import('../src/main/approvals');
    const store = await ApprovalStore.create(join(__dirname, '.tmp-sec2-approvals.db'));
    try {
      expect(() =>
        // missing title/company/source, non-http url — a smuggled renderer object
        store.approve({ id: 'x', title: '', company: '', url: 'file:///etc/passwd', source: '' } as never)
      ).toThrow();
    } finally {
      store.close();
    }
  });

  it('approve persists only known fields, dropping smuggled extras', async () => {
    const { ApprovalStore } = await import('../src/main/approvals');
    const dbPath = join(__dirname, '.tmp-sec2b-approvals.db');
    const store = await ApprovalStore.create(dbPath);
    try {
      store.approve({
        id: 'ok1',
        title: 'Engineer',
        company: 'Acme',
        url: 'https://boards.example.com/j/1',
        source: 'greenhouse',
        smuggled: 'exfiltrate-me'
      } as never);
      const rows = store.list();
      expect(rows).toHaveLength(1);
      const row = rows[0] as unknown as Record<string, unknown>;
      expect(row.url).toBe('https://boards.example.com/j/1');
      expect(row.smuggled).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it('validateApprovalJob: valid payload normalizes fit, malformed throws', async () => {
    const { validateApprovalJob } = await import('../src/main/approvals');
    const ok = validateApprovalJob({
      id: 'a', title: 'T', company: 'C', url: 'http://x.example.com', source: 's',
      fit: { score: 88.6, matchedKeywords: ['react', 42] }
    });
    expect(ok.fitScore).toBe(89);
    expect(ok.matchedKeywords).toEqual(['react']);
    expect(() => validateApprovalJob({ id: 1, title: 'T', company: 'C', url: 'https://x.example.com', source: 's' })).toThrow(/id/);
    expect(() => validateApprovalJob({ id: 'a', title: 'T', company: 'C', url: 'javascript:alert(1)', source: 's' })).toThrow();
    expect(() => validateApprovalJob(null)).toThrow();
  });

  it('validateApprovalJob: missing/null/empty source falls back to "unknown" (issue #259)', async () => {
    const { validateApprovalJob } = await import('../src/main/approvals');
    for (const source of [undefined, null, '']) {
      const safe = validateApprovalJob({ id: 'a', title: 'T', company: 'C', url: 'https://x.example.com', source });
      expect(safe.source).toBe('unknown');
    }
  });

  it('the main-process handler validates before persisting', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    // jobs:approve must not pass the raw renderer object straight to the store
    expect(src).toMatch(/jobs:approve[\s\S]{0,200}validate/);
  });
});
