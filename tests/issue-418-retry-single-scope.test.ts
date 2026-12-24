// Issue #418 (HIGH, QA round 13): Retry on ONE failed ledger row must re-run
// ONLY that job. Repro: a job failed in a 19-job run, the user uploaded a
// resume and hit Retry on that row — the run resumed as "16 of 20" over the
// WHOLE queue, with the run card listing all 19 other jobs as queued-to-follow.
// Only the needs-you review gate stopped a chain of real submissions.
//
// Root cause: the shell's 'apply:retry' handler sets the row to queued and
// calls agent.processJob(jobId) — but leaves the run scope untouched (null =
// whole queue). The shell's chain advance (onStateChange → processNextQueued)
// then freely picks the other 19 queued rows once the retried job reaches a
// stop state.
//
// Fix contract (extracted, testable retry flow — src/main/apply-retry.ts):
//  1. retryFailedJob installs a SINGLE-JOB run scope (Set([jobId])) BEFORE
//     processing — the chain advance can never queue-to-follow other rows.
//  2. The scope is NOT restored to the prior (queue-wide) scope after the
//     retried job finishes; it drains via the normal onScopeDrained path
//     (→ empty set = nothing auto-starts until a new run re-opens it).
//  3. The run view for a retry shows only the retried job ("1 of 1") — the
//     renderer scopes the run modal to the retried row.
//  4. Regression: the busy-in-flight path still annotates the row and does
//     not install a scope that would swallow the in-flight op.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { retryFailedJob } from '../src/main/apply-retry';
import { deriveRunView } from '../src/main/apply-run';
import type { BrowserContext, Page } from 'playwright-core';

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-retry-scope-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  title: 'FrontEnd Developer',
  company: 'Robin Radar',
  url: 'https://ats.example/apply',
  source: 'jobpond'
};

function fakePage(): Page {
  const mk = () => ({
    count: async () => 1,
    first: () => null,
    fill: async () => {},
    click: async () => {},
    evaluate: async () => 'input',
    getAttribute: async () => 'text',
    selectOption: async () => {}
  });
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    evaluate: async () => ({
      ok: true,
      fields: [
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
      ],
      submitText: 'Submit'
    }),
    screenshot: async () => Buffer.from('png')
  };
  (page as { locator: unknown }).locator = ((_selector: string) => {
    const btn = mk();
    const formStub = { count: async () => 1, locator: () => btn, first: () => formStub };
    return formStub;
  }) as unknown as Page['locator'];
  return page as Page;
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForState(store: ApplyStore, jobId: string, states: string[], ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const row = store.getByJobId(jobId);
    if (row && states.includes(row.state)) return row;
    await wait(10);
  }
  return store.getByJobId(jobId);
}

interface Harness {
  store: ApplyStore;
  agent: ApplyAgent;
  launches: { count: number };
  scope: { current: Set<string> | null };
}

/** Mirror of the shell wiring (index.ts): queueScope + onScopeDrained +
 * onStateChange → processNextQueued, exactly as registerIpc builds them. */
async function harness(): Promise<Harness> {
  const store = await tmpStore();
  for (const id of ['j1', 'j2', 'j3']) {
    store.enqueue({ id, ...JOB, url: `https://ats.example/${id}/apply` });
  }
  const scope: { current: Set<string> | null } = { current: null };
  const launches = { count: 0 };
  const agent = new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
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
    launchContext: async () => {
      launches.count += 1;
      return fakeContext(fakePage());
    },
    onStateChange: () => {
      agent.processNextQueued();
    },
    queueScope: () => scope.current,
    onScopeDrained: () => {
      scope.current = new Set();
    }
  });
  return { store, agent, launches, scope };
}

describe('#418: Retry scopes the run to the single failed row', () => {
  it('retrying j1 processes ONLY j1 — j2/j3 are never queued-to-follow', async () => {
    const h = await harness();
    h.store.setState('j1', 'failed', 'Resume not attached');
    const res = await retryFailedJob('j1', {
      resumeRun: () => h.agent.resumeRun(),
      enableAutopilot: () => h.store.enableAutopilot(),
      queueRow: (id) => h.store.setState(id, 'queued'),
      processJob: (id) => h.agent.processJob(id),
      getScope: () => h.scope.current,
      setScope: (s) => {
        h.scope.current = s;
      },
      setNote: (id, note) => h.store.setNote(id, note),
      isBusyInFlightError: () => false
    });
    expect(res.ok).toBe(true);
    const j1 = await waitForState(h.store, 'j1', ['awaiting-review']);
    expect(j1?.state).toBe('awaiting-review');
    await wait(150); // every deferred chain advance gets its chance
    // Without the single-job scope the chain advance picks j2 next — the exact
    // "16 of 20" defect. With it, j2/j3 must still be queued and NO second
    // browser launch may happen.
    expect(h.store.getByJobId('j2')!.state).toBe('queued');
    expect(h.store.getByJobId('j3')!.state).toBe('queued');
    expect(h.launches.count).toBe(1);
    h.store.close();
  });

  it('the retry scope is a single-job Set([jobId]) installed BEFORE processing', async () => {
    const h = await harness();
    h.store.setState('j1', 'failed', 'no resume');
    const installed: Array<Set<string> | null> = [];
    await retryFailedJob('j1', {
      resumeRun: () => h.agent.resumeRun(),
      enableAutopilot: () => h.store.enableAutopilot(),
      queueRow: (id) => h.store.setState(id, 'queued'),
      processJob: async (id) => {
        installed.push(h.scope.current ? new Set(h.scope.current) : null);
      },
      getScope: () => h.scope.current,
      setScope: (s) => {
        h.scope.current = s;
      },
      setNote: (id, note) => h.store.setNote(id, note),
      isBusyInFlightError: () => false
    });
    expect(installed).toEqual([new Set(['j1'])]);
    h.store.close();
  });

  it('a retry that FAILS again drains to an empty scope — other rows stay queued', async () => {
    const h = await harness();
    h.store.setState('j1', 'failed', 'no resume');
    // Make the retried job fail again: the agent page navigation throws.
    const failingAgent = new ApplyAgent({
      applyStore: h.store,
      profileDir: 'X:\\irrelevant',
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
      launchContext: async () => {
        h.launches.count += 1;
        const page: Partial<Page> = {
          goto: (async () => {
            throw new Error('navigation failed');
          }) as unknown as Page['goto'],
          url: () => 'about:blank',
          isClosed: () => false
        };
        return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
      },
      onStateChange: () => {
        failingAgent.processNextQueued();
      },
      queueScope: () => h.scope.current,
      onScopeDrained: () => {
        h.scope.current = new Set();
      }
    });
    const res = await retryFailedJob('j1', {
      resumeRun: () => failingAgent.resumeRun(),
      enableAutopilot: () => h.store.enableAutopilot(),
      queueRow: (id) => h.store.setState(id, 'queued'),
      processJob: (id) => failingAgent.processJob(id),
      getScope: () => h.scope.current,
      setScope: (s) => {
        h.scope.current = s;
      },
      setNote: (id, note) => h.store.setNote(id, note),
      isBusyInFlightError: () => false
    });
    expect(res.ok).toBe(true);
    const j1 = await waitForState(h.store, 'j1', ['failed']);
    expect(j1?.state).toBe('failed');
    await wait(150);
    // j2/j3 must never be picked up by the chain advance.
    expect(h.store.getByJobId('j2')!.state).toBe('queued');
    expect(h.store.getByJobId('j3')!.state).toBe('queued');
    // The drained single-job scope becomes an EMPTY set (issue #239 semantics):
    // nothing auto-starts until an explicit new run re-opens the scope.
    expect(h.scope.current).toEqual(new Set());
    h.store.close();
  });

  it('the run view for a retry shows only the retried job ("1 of 1")', () => {
    const rows = [
      { job_id: 'j1', title: 'FrontEnd Developer', company: 'Robin Radar', state: 'filling', error: '', excluded: 0 },
      { job_id: 'j2', title: 'Backend Engineer', company: 'Filler Corp', state: 'queued', error: '', excluded: 0 }
    ] as never[];
    const view = deriveRunView(rows, undefined, new Set(['j1']));
    expect(view.items.map((i) => i.jobId)).toEqual(['j1']);
    expect(view.current?.total).toBe(1);
    expect(view.current?.position).toBe(1);
  });

  it('the real apply:retry handler delegates to retryFailedJob (source contract)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    const handler = src.slice(src.indexOf("'apply:retry'"));
    expect(handler).toContain('retryFailedJob(');
  });
});
