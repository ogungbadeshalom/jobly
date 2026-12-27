import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { ApplyScheduler, type SchedulerDeps } from '../src/main/apply-scheduler';
import { LICENSE_REQUIRED_MESSAGE } from '../src/main/license';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * docs/DESIGN-auth-and-licensing.md §4.4 — license-gate.test.ts (the
 * agent-level gate): the run with a valid license proceeds end-to-end (the
 * existing fixtures); the run without → the row refuses with the license
 * reason BEFORE any browser launch; the expiry mid-queue → the in-flight row
 * completes, the NEXT scheduled start refuses.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-license-gate-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}

const JOB = {
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/apply',
  source: 'greenhouse'
};

function makeSchedulerDeps(): SchedulerDeps {
  return {
    now: () => Date.UTC(2026, 11, 28, 12, 0, 0),
    rng: () => 0.5,
    dayKeyOf: (t) => new Date(t).toISOString().slice(0, 10),
    hourOf: () => 12
  };
}

interface FakePageState {
  url: string;
}

function fakePage(url: string): { page: Page; state: FakePageState } {
  const state: FakePageState = { url };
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
    goto: (async (u: string) => {
      state.url = u;
    }) as unknown as Page['goto'],
    url: () => state.url,
    isClosed: () => false,
    evaluate: ((_fn: unknown) => {
      // #451: the post-submit evidence probe — model a successful submit.
      if (String(_fn).includes('formPresent')) {
        return Promise.resolve({ url: state.url, formPresent: true, success: true, errors: [] });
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

describe('the licensing gate at the scheduler entry', () => {
  it('the scheduler refuses with the license reason ahead of every other check', () => {
    const s = new ApplyScheduler(makeSchedulerDeps(), 20, undefined, () => false);
    // Even with no gap/window pressure the license refusal fires first.
    expect(s.canStart({ url: 'https://ats.example/1' })).toEqual({
      ok: false,
      waitMs: 0,
      reason: 'license'
    });
    // Flag off / valid license → normal flow.
    const open = new ApplyScheduler(makeSchedulerDeps(), 20, undefined, () => true);
    expect(open.canStart({ url: 'https://ats.example/1' })).toEqual({ ok: true });
    const inert = new ApplyScheduler(makeSchedulerDeps());
    expect(inert.canStart({ url: 'https://ats.example/1' })).toEqual({ ok: true });
  });

  it('an invalid license refuses the row BEFORE any browser launch; the rest of the queue stays queued', async () => {
    const store = await tmpStore();
    let launches = 0;
    const { page } = fakePage(JOB.url);
    const ctx = fakeContext(page);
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
        launches += 1;
        return ctx;
      },
      onStateChange: () => {},
      scheduler: new ApplyScheduler(makeSchedulerDeps(), 20, undefined, () => false)
    });
    store.enqueue({ id: 'j1', ...JOB, url: 'https://ats.example/j1/apply' });
    store.enqueue({ id: 'j2', ...JOB, url: 'https://ats.example/j2/apply' });

    agent.processNextQueued();
    const refused = await waitForState(store, 'j1', ['failed']);
    expect(refused?.state).toBe('failed');
    expect(refused?.error).toBe(LICENSE_REQUIRED_MESSAGE);
    expect(launches).toBe(0); // no browser, ever
    // The chain stops: j2 stays queued (activation → retry, nothing consumed).
    expect(store.getByJobId('j2')?.state).toBe('queued');
  });

  it('mid-queue expiry: the in-flight row completes, the NEXT scheduled start refuses', async () => {
    const store = await tmpStore();
    let licensed = true;
    let launches = 0;
    const { page } = fakePage(JOB.url);
    const ctx = fakeContext(page);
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
        launches += 1;
        return ctx;
      },
      onStateChange: () => agent.processNextQueued(),
      scheduler: new ApplyScheduler(makeSchedulerDeps(), 20, undefined, () => licensed)
    });
    store.enqueue({ id: 'j1', ...JOB, url: 'https://ats.example/j1/apply' });
    store.enqueue({ id: 'j2', ...JOB, url: 'https://ats.example/j2/apply' });

    agent.processNextQueued();
    // j1 launches and runs; flip the license while it is in flight.
    await waitForState(store, 'j1', ['filling', 'awaiting-review', 'submitted']);
    licensed = false;
    const finished = await waitForState(store, 'j1', ['submitted', 'failed', 'awaiting-review']);
    // The in-flight row was NEVER interrupted by the gate.
    expect(finished?.state).not.toBe('failed');
    expect(finished?.error).not.toBe(LICENSE_REQUIRED_MESSAGE);
    // The next scheduled start (j2) refuses with the license reason — and
    // exactly one browser launch happened in total (j1's).
    await waitForState(store, 'j2', ['failed'], 3000);
    expect(store.getByJobId('j2')?.error).toBe(LICENSE_REQUIRED_MESSAGE);
    expect(launches).toBe(1);
  });
});
