import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, enqueueNewApprovals } from '../src/main/apply-queue';
import { selectRunQueue } from '../src/main/apply-run';
import { ApplyAgent } from '../src/main/apply-agent';
import type { ApplicationRow } from '../src/main/apply-queue';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #361: an apply run must never touch EXCLUDED jobs. Root cause:
 * enqueueApprovalsIntoQueue replayed every approval into the queue on every
 * plan build / run start, and enqueue's upsert clears the excluded flag
 * (issue #139) — so `wipe the queue`'s 20 exclusions were silently undone at
 * Proceed: the plan said 3, the run narrated 23 and filled the excluded ones.
 *
 * Fix (fail-closed, three layers):
 *  1. approval replay enqueues only approvals NOT already in the queue —
 *     an existing row's exclusion flag is never touched;
 *  2. selectRunQueue drops excluded rows before the run picks its queue;
 *  3. the agent re-checks the row's exclusion at execution time, before any
 *     claim or browser launch — an excluded job passed directly (stale plan
 *     scope, resurrected approval) is skipped and journaled as
 *     excluded-skipped, never opened.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-361-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const job = (id: string, company: string) => ({
  id,
  title: 'Role',
  company,
  url: `https://ats.example/${id}/apply`,
  source: 'greenhouse'
});

const approvalRow = (id: string, company: string) => ({
  job_id: id,
  title: 'Role',
  company,
  url: `https://ats.example/${id}/apply`,
  source: 'greenhouse',
  fit_score: 80
});

describe('issue #361 — approval replay never resurrects excluded rows', () => {
  it('the 20 wiped jobs stay excluded; only the 3 new approvals enqueue', async () => {
    const store = await tmpStore();
    for (let i = 1; i <= 20; i++) store.enqueue(job(`live${i}`, `LiveCo${i}`));
    for (let i = 1; i <= 20; i++) store.setExcluded(`live${i}`, true);
    for (const [id, co] of [['m1', 'Acme Corp'], ['m2', 'Pixel Works'], ['m3', 'Coffee Co']] as const)
      store.enqueue(job(id, co));

    // The QA flow's approvals.db still holds all 23. Replay it (what
    // enqueueApprovalsIntoQueue does at every plan build / run start).
    const approvals = [
      ...Array.from({ length: 20 }, (_, i) => approvalRow(`live${i + 1}`, `LiveCo${i + 1}`)),
      approvalRow('m1', 'Acme Corp'),
      approvalRow('m2', 'Pixel Works'),
      approvalRow('m3', 'Coffee Co')
    ];
    enqueueNewApprovals(store, approvals);

    expect(store.queued()).toHaveLength(3);
    for (let i = 1; i <= 20; i++) {
      const row = store.getByJobId(`live${i}`);
      expect(row?.excluded).toBeTruthy();
      expect(row?.state).toBe('queued');
    }
    store.close();
  });

  it('still enqueues an approval whose queue row is missing (idempotent-replay contract)', async () => {
    const store = await tmpStore();
    enqueueNewApprovals(store, [approvalRow('fresh1', 'Acme Corp')]);
    expect(store.getByJobId('fresh1')?.state).toBe('queued');
    store.close();
  });
});

describe('issue #361 — selectRunQueue drops excluded rows', () => {
  const row = (jobId: string, excluded: number): ApplicationRow => ({
    id: 0,
    job_id: jobId,
    title: 'Role',
    company: 'Co',
    url: `https://ats.example/${jobId}/apply`,
    source: 'greenhouse',
    state: 'queued',
    error: '',
    excluded,
    fitScore: null,
    interview_preview: '',
    run_id: '',
    epoch: 0,
    lease_heartbeat: 0,
    attempts: 0,
    created_at: '',
    updated_at: ''
  });

  it('excluded rows are never selected, even when the plan scope names them', () => {
    const allQueued = [
      row('ex1', 1),
      row('ex2', 1),
      row('in1', 0),
      row('in2', 0),
      row('in3', 0)
    ];
    const sel = selectRunQueue(allQueued, new Set(['ex1', 'ex2', 'in1', 'in2', 'in3']));
    expect(sel.queue.map((r) => r.job_id).sort()).toEqual(['in1', 'in2', 'in3']);
  });

  it('a scope of ONLY excluded rows selects nothing (no silent fallback to the whole queue)', () => {
    const allQueued = [row('ex1', 1), row('other', 0)];
    const sel = selectRunQueue(allQueued, new Set(['ex1']));
    expect(sel.queue).toHaveLength(0);
    expect(sel.scopeReopened).toBe(false);
  });
});

// ── agent-level fail-closed check ────────────────────────────────────────────

const JOB = {
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/apply',
  source: 'greenhouse'
};

function fakePage(): { page: Page; opens: { count: number } } {
  const opens = { count: 0 };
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
    goto: (async () => {
      opens.count += 1;
    }) as unknown as Page['goto'],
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
  return { page: page as Page, opens };
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

describe('issue #361 — the run skips an excluded job passed directly (fail-closed)', () => {
  it('processJob on an excluded row: no browser, row stays queued, journaled excluded-skipped', async () => {
    const store = await tmpStore();
    store.enqueue(job('ex1', 'Accenture'));
    store.enqueue(job('in1', 'Acme Corp'));
    store.setExcluded('ex1', true);

    const { page, opens } = fakePage();
    const skipped: string[] = [];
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
      launchContext: vi.fn(async () => fakeContext(page)),
      onExcludedSkipped: (row) => skipped.push(row.job_id),
      onStateChange: () => {}
    });

    await agent.processJob('ex1');

    const row = store.getByJobId('ex1');
    expect(row?.state).toBe('queued');
    expect(row?.excluded).toBeTruthy();
    expect(opens.count).toBe(0);
    expect(skipped).toEqual(['ex1']);

    // The run continues with the included job — exclusion never stalls it.
    await agent.processJob('in1');
    await vi.waitFor(() => {
      expect(store.getByJobId('in1')?.state).toBe('awaiting-review');
    });
    store.close();
  });

  it('a 20-excluded + 3-included queue runs exactly the 3 (auto-advance never touches excluded ids)', async () => {
    const store = await tmpStore();
    for (let i = 1; i <= 20; i++) store.enqueue(job(`live${i}`, `LiveCo${i}`));
    for (let i = 1; i <= 20; i++) store.setExcluded(`live${i}`, true);
    for (const [id, co] of [['m1', 'Acme Corp'], ['m2', 'Pixel Works'], ['m3', 'Coffee Co']] as const)
      store.enqueue(job(id, co));

    const { page, opens } = fakePage();
    const touched: string[] = [];
    let agent: ApplyAgent;
    agent = new ApplyAgent({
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
      launchContext: vi.fn(async () => fakeContext(page)),
      onStateChange: (_jobId, state) => {
        touched.push(`${_jobId}:${state}`);
        if (state === 'awaiting-review') agent.cancel(_jobId); // advance the chain
      }
    });

    await agent.processNextQueued();
    await vi.waitFor(
      () => {
        const done = ['m1', 'm2', 'm3'].every(
          (id) => store.getByJobId(id)?.state === 'cancelled' || store.getByJobId(id)?.state !== 'queued'
        );
        expect(done).toBe(true);
      },
      { timeout: 5000 }
    );

    for (let i = 1; i <= 20; i++) {
      expect(store.getByJobId(`live${i}`)?.state).toBe('queued');
      expect(store.getByJobId(`live${i}`)?.excluded).toBeTruthy();
    }
    // Browser opened only for the 3 included jobs.
    expect(opens.count).toBeLessThanOrEqual(3);
    store.close();
  });
});
