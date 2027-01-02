import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #558 §3 (PR-2) — DEDUPE + STOP-LATCH.
 * "One apply per job URL across runs (dedupe); the stop-latch checked before
 * every submit AND every queue pop."
 *
 * Dedupe (applied_keys on canonical req id) is covered by PR-C. This suite
 * pins the STOP-LATCH half: a run that has been stopped must refuse a submit
 * BEFORE the submit click — even when the store CAS gate has already been
 * acquired (a Stop arriving after the review gate but before the click must
 * not fire the submit).
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-stop-latch-'));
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

function clickRecordingPage(clicks: string[]): Page {
  const page = {
    url: () => 'https://ats.example/j1/apply',
    isClosed: () => false,
    locator: () => ({
      count: async () => 1,
      first: () => null,
      click: async () => { clicks.push('click'); },
      evaluate: async () => 'input',
      getAttribute: async () => 'text'
    }) as never,
    evaluate: async (fn: unknown) => {
      // The pre-submit verify reads document.title — a blank title (generic
      // or unset) must never trip a form_mismatch.
      if (typeof fn === 'function' && String(fn).includes('document.title')) return '';
      return { url: 'https://ats.example/j1/apply', formPresent: false, success: true, errors: [] };
    },
    waitForLoadState: async () => {},
    on: () => {},
    off: () => {}
  } as unknown as Page;
  return page;
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

function makeAgent(store: ApplyStore, ctx: BrowserContext) {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    launchContext: async () => ctx
  });
}

function primeToReview(store: ApplyStore): void {
  store.enqueue(JOB);
  store.setState(JOB.id, 'filling');
  store.setState(JOB.id, 'awaiting-review');
}

describe('PR-2 — stop-latch before submit', () => {
  it('a stopped run refuses submit BEFORE the click even when the store CAS is acquired', async () => {
    const store = await tmpStore();
    primeToReview(store);
    store.enableAutopilot(); // CAS armed
    store.casClaim(JOB.id, 'run-1', 0); // store CAS passes (epoch 0)
    const clicks: string[] = [];
    const page = clickRecordingPage(clicks);
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    // The user hits Stop after the review gate: the run's stop-latch is set.
    agent.stopRun();

    await expect(agent.submit(JOB.id)).rejects.toThrow(/stop/i);
    expect(clicks).toEqual([]); // NO submit click fired
    store.close();
  });

  it('a live run (not stopped) still submits', async () => {
    const store = await tmpStore();
    primeToReview(store);
    store.enableAutopilot();
    store.casClaim(JOB.id, 'run-1', 0);
    const clicks: string[] = [];
    const page = clickRecordingPage(clicks);
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    await agent.submit(JOB.id);
    expect(clicks).toEqual(['click']);
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    store.close();
  });
});

describe('PR-2 — dedupe across runs (one apply per job URL)', () => {
  it('a second enqueue of the same canonical URL is blocked even after a prior run', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.setState(JOB.id, 'unknown-submit');
    store.markApplied(JOB.id); // a prior run left the applied key
    const res = store.enqueue({ ...JOB, id: 'j1-again', url: 'https://ats.example/j1/apply' });
    expect(res.enqueued).toBe(false);
    expect(res.reason).toContain('duplicate');
    expect(store.getByJobId('j1-again')).toBeUndefined();
    store.close();
  });
});