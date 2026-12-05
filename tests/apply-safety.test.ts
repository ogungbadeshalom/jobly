import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent, agentWindowMatchesJob } from '../src/main/apply-agent';
import type { ApplicationRow } from '../src/main/apply-queue';

/**
 * Issue #23 reproduction: double-submit race, submit-after-navigation,
 * queue stall and stuck transient rows.
 *
 * ApplyAgent only touches Electron through the BrowserWindow it creates in
 * window(); we stub that private field so the real submit/processJob logic
 * runs against a fake page.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-apply-safety-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

interface FakeWin {
  isDestroyed: () => boolean;
  webContents: {
    executeJavaScript: (script: string) => Promise<unknown>;
    getURL: () => string;
    capturePage: () => Promise<null>;
  };
  loadURL: (url: string) => Promise<void>;
  setTitle: (t: string) => void;
}

/** Fake agent window: counts submit clicks, reports a settable current URL. */
function fakeWindow(opts: { url?: string; loadDelay?: number } = {}) {
  const state = { clicks: 0, url: opts.url ?? JOB.url };
  const win: FakeWin = {
    isDestroyed: () => false,
    setTitle: () => {},
    loadURL: async (url: string) => {
      if (opts.loadDelay) await new Promise((r) => setTimeout(r, opts.loadDelay));
      state.url = url;
    },
    webContents: {
      getURL: () => state.url,
      capturePage: async () => null,
      executeJavaScript: async (script: string) => {
        if (script.includes('btn.click()')) {
          state.clicks += 1;
          return { ok: true };
        }
        // scrape script
        return {
          ok: true,
          fields: [{ id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }],
          submitText: 'Submit'
        };
      }
    }
  };
  return { win, state };
}

function makeAgent(store: ApplyStore) {
  return new ApplyAgent({
    applyStore: store,
    getProfile: () => ({
      title: 'Engineer',
      skills: ['js'],
      summary: '',
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.c'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {}
  });
}

function prime(store: ApplyStore, row?: Partial<ApplicationRow>): void {
  store.enqueue(JOB);
  store.setState(JOB.id, 'filling');
  store.setState(JOB.id, 'awaiting-review');
  if (row) store.setState(JOB.id, (row.state as never) ?? 'awaiting-review', row.error ?? '');
}

describe('agentWindowMatchesJob (pure URL match)', () => {
  it('accepts the same URL, trailing slash and case-insensitive host', () => {
    expect(agentWindowMatchesJob('https://ats.example/j1/apply', 'https://ats.example/j1/apply')).toBe(true);
    expect(agentWindowMatchesJob('https://ats.example/j1/apply/', 'https://ats.example/j1/apply')).toBe(true);
    expect(agentWindowMatchesJob('HTTPS://ATS.example/j1/apply', 'https://ats.example/j1/apply')).toBe(true);
  });

  it('rejects a different path, host or garbage', () => {
    expect(agentWindowMatchesJob('https://ats.example/j2/apply', 'https://ats.example/j1/apply')).toBe(false);
    expect(agentWindowMatchesJob('https://other.example/j1/apply', 'https://ats.example/j1/apply')).toBe(false);
    expect(agentWindowMatchesJob('about:blank', 'https://ats.example/j1/apply')).toBe(false);
  });
});

describe('bug 1 — double-submit race', () => {
  it('clicks the real form only once when Submit is clicked twice rapidly', async () => {
    const store = await tmpStore();
    prime(store);
    const agent = makeAgent(store);
    const { win, state } = fakeWindow();
    (agent as unknown as { win: FakeWin }).win = win;

    // Two rapid Submit clicks (ApplyPanel does not disable the button).
    // First goes through; the second is rejected by the single-flight guard
    // without a second click on the real form.
    const results = await Promise.allSettled([agent.submit(JOB.id), agent.submit(JOB.id)]);
    expect(state.clicks).toBe(1);
    const rejected = results.find((r) => r.status === 'rejected') as
      | PromiseRejectedResult
      | undefined;
    expect(rejected?.reason).toBeInstanceOf(Error);
    expect(rejected!.reason.message).toMatch(/in flight/);
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    store.close();
  });
});

describe('issue #32 — cancel ("don\'t apply") path', () => {
  it('moves awaiting-review to terminal cancelled without touching the page', async () => {
    const store = await tmpStore();
    prime(store);
    const agent = makeAgent(store);
    const { win, state } = fakeWindow();
    (agent as unknown as { win: FakeWin }).win = win;

    agent.cancel(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('cancelled');
    // the agent window was never used — no clicks, no navigation
    expect(state.clicks).toBe(0);
    expect(state.url).toBe(JOB.url);
    // cancelled is terminal: cancel again / submit / retry all refuse
    expect(() => agent.cancel(JOB.id)).toThrow(/not awaiting review/);
    await expect(agent.submit(JOB.id)).rejects.toThrow(/not awaiting review/);
    expect(() => store.setState(JOB.id, 'queued')).toThrow(/illegal transition/);
    store.close();
  });
});

describe('issue #32 — review answers filled before submit (features-6)', () => {
  it('fills typed answers into the form before clicking submit', async () => {
    const store = await tmpStore();
    prime(store);
    const agent = makeAgent(store);
    const { win, state } = fakeWindow();
    const scripts: string[] = [];
    const origExec = win.webContents.executeJavaScript;
    win.webContents.executeJavaScript = async (script: string) => {
      scripts.push(script);
      return origExec(script);
    };
    (agent as unknown as { win: FakeWin }).win = win;

    await agent.submit(JOB.id, { q1: 'Great team and stack.' });
    expect(state.clicks).toBe(1);
    const fillScript = scripts.find((s) => s.includes('Great team and stack.'));
    expect(fillScript).toBeTruthy();
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    store.close();
  });

  it('does not click submit when the answer fill fails', async () => {
    const store = await tmpStore();
    prime(store);
    const agent = makeAgent(store);
    const { win, state } = fakeWindow();
    // fail the fill script only (scrape/submit helpers still succeed)
    const origExec = win.webContents.executeJavaScript;
    win.webContents.executeJavaScript = async (script: string) => {
      if (script.includes('const fills =')) return { ok: false, results: [] };
      return origExec(script);
    };
    (agent as unknown as { win: FakeWin }).win = win;

    await expect(agent.submit(JOB.id, { q1: 'x' })).rejects.toThrow(/review answers/);
    expect(state.clicks).toBe(0);
    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    store.close();
  });
});

describe('bug 2 — submit after navigation', () => {  it('refuses to click when the agent window navigated away from the job URL', async () => {
    const store = await tmpStore();
    prime(store);
    const agent = makeAgent(store);
    // Window was reused for the next job / redirected after the review pause.
    const { win, state } = fakeWindow({ url: 'https://other.example/j2/apply' });
    (agent as unknown as { win: FakeWin }).win = win;

    await expect(agent.submit(JOB.id)).rejects.toThrow(/no longer on/);
    expect(state.clicks).toBe(0);
    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    store.close();
  });
});

describe('bug 3 — stuck transient rows', () => {
  it('a row left in filling by a quit can be retried after reopening', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-apply-safety-'));
    dirs.push(dir);
    const dbPath = join(dir, 'apply.db');
    const s1 = await ApplyStore.create(dbPath);
    s1.enqueue(JOB);
    s1.setState(JOB.id, 'filling');
    // simulate app quit mid-fill
    s1.close();

    const s2 = await ApplyStore.create(dbPath);
    const row = s2.getByJobId(JOB.id)!;
    expect(['filling', 'awaiting-review']).toContain(row.state);
    // startup recovery sweeps the stuck row into retryable 'failed'
    const recovered = s2.recoverInterrupted();
    expect(recovered.map((r) => r.job_id)).toEqual([JOB.id]);
    expect(s2.getByJobId(JOB.id)!.state).toBe('failed');
    // and retry no longer throws an illegal transition at the renderer
    expect(() => s2.setState(JOB.id, 'queued')).not.toThrow();
    s2.close();
  });

  it('chains to the next queued job when the current one reaches a stop state', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.enqueue({ ...JOB, id: 'j2', url: 'https://ats.example/j2/apply' });
    const agent = makeAgent(store);
    const j1 = fakeWindow();
    const j2 = fakeWindow();
    let active = j1;
    // window() returns whichever fake matches the currently loaded URL
    (agent as unknown as { win: FakeWin }).win = new Proxy<FakeWin>(j1.win, {
      get(_t, prop) {
        if (prop === 'webContents') return active.win.webContents;
        if (prop === 'loadURL') {
          return async (url: string) => {
            active = url.includes('j2') ? j2 : j1;
            await active.win.loadURL(url);
          };
        }
        return Reflect.get(active.win, prop as keyof FakeWin);
      }
    });

    await agent.processJob('j1'); // reaches awaiting-review
    expect(store.getByJobId('j1')!.state).toBe('awaiting-review');
    // The queue must keep going without the user pressing Start again.
    (agent as unknown as { processNextQueued: () => Promise<void> }).processNextQueued();
    await new Promise((r) => setTimeout(r, 10));
    expect(store.getByJobId('j2')!.state).toBe('awaiting-review');
    store.close();
  });
});
