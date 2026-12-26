import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #239 repro: a 3-job explicit-count plan ("apply to the 3 best-fit
 * jobs") must process exactly those 3 jobs and stop. The scope exists
 * (plannedJobIds → startApplyRun filter → queueScope), but the shell's
 * onStateChange handler clears the scope when the plan DRAINS (no planned
 * row queued/filling/awaiting-review) — while the agent's singleFlight guard
 * still holds a DEFERRED processNextQueued() that fires after the guard
 * releases. By then the scope is null, so the deferred advance picks the
 * first UNPLANNED queued row and the run keeps going past the plan.
 *
 * Shell wiring mirrored from src/main/index.ts onStateChange:
 *   agent.processNextQueued();          // rejected while busy
 *   if (plannedJobIds) {                // drain check
 *     const stillActive = ...queued/filling/awaiting-review...;
 *     if (!stillActive) plannedJobIds = null;
 *   }
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-plan-scope-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/apply',
  source: 'greenhouse'
};

interface FakePageState {
  clicks: number;
  url: string;
}

function fakePage(): { page: Page; state: FakePageState } {
  const state: FakePageState = { clicks: 0, url: JOB.url };
  const mk = () => ({
    count: async () => 1,
    first: () => null,
    fill: async () => {},
    click: async () => {
      state.clicks += 1;
    },
    evaluate: async () => 'input',
    getAttribute: async () => 'text',
    selectOption: async () => {}
  });
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      state.url = url;
    }) as unknown as Page['goto'],
    url: () => state.url,
    isClosed: () => false,
    evaluate: ((_fn: unknown) => {
      // #451: the post-submit evidence probe (its function source carries
      // formPresent) — this fake models a page whose submit succeeds inline.
      if (String(_fn).includes('formPresent')) {
        return Promise.resolve({
          url: state.url,
          formPresent: true,
          success: true,
          errors: []
        });
      }
      return Promise.resolve({
        ok: true,
        fields: [
          { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
        ],
        submitText: 'Submit'
      });
    }) as unknown as Page['evaluate'],
    screenshot: async () => Buffer.from('png')
  };
  // clickSubmit routes through locator('form')
  (page as { locator: unknown }).locator = ((_selector: string) => {
    const btn = mk();
    const formStub = { count: async () => 1, locator: () => btn, first: () => formStub };
    return formStub;
  }) as unknown as Page['locator'];
  return { page: page as Page, state };
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

function makeAgent(
  store: ApplyStore,
  ctx: BrowserContext,
  handlers: {
    onStateChange: () => void;
    queueScope: () => Set<string> | null;
    onScopeDrained?: () => void;
  }
) {
  return new ApplyAgent({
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
    launchContext: async () => ctx,
    queueScope: handlers.queueScope,
    onScopeDrained: handlers.onScopeDrained,
    onStateChange: handlers.onStateChange
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until the row reaches one of the given states (or timeout). */
async function waitForState(store: ApplyStore, jobId: string, states: string[], ms = 2000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const row = store.getByJobId(jobId);
    if (row && states.includes(row.state)) return row;
    await wait(10);
  }
  return store.getByJobId(jobId);
}

describe('issue #239 — explicit-count plan scope must survive the plan drain', () => {
  it('a drained 3-job plan does NOT let the deferred auto-advance start unplanned rows', async () => {
    const store = await tmpStore();
    const rows = ['j1', 'j2', 'j3', 'j4'].map((job_id) => ({
      id: job_id,
      ...JOB,
      url: `https://ats.example/${job_id}/apply`
    }));
    for (const r of rows) store.enqueue(r);

    // Mirrors index.ts (post-fix wiring): scope = the 3 planned ids;
    // onStateChange advances the queue; the agent releases the scope via
    // onScopeDrained once no planned row is queued/filling/awaiting-review —
    // and the drain marker is an EMPTY set, not null (null = whole queue).
    let plannedJobIds: Set<string> | null = new Set(['j1', 'j2', 'j3']);
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page), {
      queueScope: () => plannedJobIds,
      onScopeDrained: () => {
        plannedJobIds = new Set();
      },
      onStateChange: () => {
        agent.processNextQueued();
      }
    });

    // Start the plan: j1 fills to awaiting-review; the agent's auto-advance
    // chains j2 and j3 the same way (awaiting-review is a chain point).
    await agent.processJob('j1');
    for (const id of ['j1', 'j2', 'j3']) {
      const row = await waitForState(store, id, ['awaiting-review']);
      expect(row?.state).toBe('awaiting-review');
    }

    // Guided-mode review: user "Don't apply" on two, submits the last one.
    agent.cancel('j1');
    agent.cancel('j2');
    await agent.submit('j3'); // guard-holding op; onStateChange fires mid-guard
    await waitForState(store, 'j3', ['submitted']);

    // Give the deferred auto-advance (setImmediate after guard release)
    // every chance to misbehave.
    await wait(100);

    const j4 = store.getByJobId('j4');
    expect(j4?.state).toBe('queued');
    // The drained plan must be an empty-set marker, not null (null = the
    // whole queue — the very leak this test guards against).
    expect(plannedJobIds).not.toBeNull();
    expect(plannedJobIds!.size).toBe(0);
    store.close();
  });

  it('an explicit start after the drain re-opens the scope (unplanned rows become reachable)', async () => {
    const store = await tmpStore();
    const rows = ['j1', 'j4'].map((job_id) => ({
      id: job_id,
      ...JOB,
      url: `https://ats.example/${job_id}/apply`
    }));
    for (const r of rows) store.enqueue(r);

    // Drained plan: the marker blocks every auto-pickup.
    let plannedJobIds: Set<string> | null = new Set();
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page), {
      queueScope: () => plannedJobIds,
      onScopeDrained: () => {
        plannedJobIds = new Set();
      },
      onStateChange: () => {
        agent.processNextQueued();
      }
    });

    // The shell's startApplyRun re-opens an empty scope for a fresh run —
    // simulate exactly that seam.
    agent.processNextQueued(); // empty scope → no pickup, no drain re-fire loop
    plannedJobIds = null; // what startApplyRun does when it sees an empty set
    agent.processNextQueued();

    const j4row = await waitForState(store, 'j4', ['awaiting-review']);
    expect(j4row?.state).toBe('awaiting-review');
    store.close();
  });
});
