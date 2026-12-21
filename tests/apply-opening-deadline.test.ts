import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import {
  ApplyAgent,
  DEFAULT_OPENING_DEADLINE_MS,
  isBusyInFlightError
} from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #295: a real ATS apply hang — the OPENING leg (browser launch /
 * navigation) never completed, the row sat in `queued`/OPENING forever with
 * the singleFlight guard held, and every retry silently no-op'd with
 * "another apply operation is already in flight".
 *
 * Fixes pinned here:
 * 1. the OPENING leg runs under a bounded deadline (60s) — on expiry the row
 *    fails with the guide's promised "took too long to load" copy, the guard
 *    RELEASES (no deadlock), and the run can continue;
 * 2. a retry refused while busy is recognized (isBusyInFlightError) so the
 *    IPC layer can surface it on the row instead of swallowing it.
 */

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-opening-deadline-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}

const JOB = {
  id: 'j1',
  title: 'Senior UI/UX',
  company: 'Arcsen',
  url: 'https://apply.workable.com/j/4819BB0943',
  source: 'workable'
};

function makeAgent(
  store: ApplyStore,
  launchContext: () => Promise<BrowserContext>,
  onActivity?: (event: { operation: string; type: string }) => void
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
    onStateChange: () => {},
    onActivity,
    launchContext
  });
}

describe('issue #295 — OPENING-leg deadline', () => {
  it('defaults to 60s', () => {
    expect(DEFAULT_OPENING_DEADLINE_MS).toBe(60_000);
  });

  it('fails the row with the guide message and releases the guard when the launch hangs', async () => {
    vi.useFakeTimers();
    const store = await tmpStore();
    store.enqueue(JOB);
    // First launch hangs forever (the #295 hang: connectOverCDP never
    // settles); the retry's launch succeeds — proving the guard released.
    let launches = 0;
    const agent = makeAgent(store, async () => {
      launches += 1;
      if (launches === 1) return new Promise<BrowserContext>(() => {});
      return { newPage: async () => fakeQuickPage().page } as unknown as BrowserContext;
    });
    const failing = agent.processJob(JOB.id);
    // Advance past the deadline; the deadline promise must reject and the
    // row must fail — not hang.
    await vi.advanceTimersByTimeAsync(DEFAULT_OPENING_DEADLINE_MS + 1_000);
    await failing;
    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('failed');
    expect(row.error).toMatch(/took too long to load/i);
    // The singleFlight guard MUST be released — a retry can start a new op.
    expect(agent.isBusy()).toBe(false);
    store.enqueue({ ...JOB, id: 'j2', url: 'https://apply.workable.com/j/2' });
    await expect(agent.processJob('j2')).resolves.toBeUndefined();
    expect(store.getByJobId('j2')!.state).not.toBe('queued');
    store.close();
  });

  it('issue #312: a never-resolving launch fires the deadline AND leaves log entries', async () => {
    vi.useFakeTimers();
    const store = await tmpStore();
    store.enqueue(JOB);
    const events: Array<{ operation: string; type: string }> = [];
    const agent = makeAgent(
      store,
      () => new Promise<BrowserContext>(() => {}), // launch never resolves
      (e) => events.push({ operation: e.operation, type: e.type })
    );
    const failing = agent.processJob(JOB.id);
    await vi.advanceTimersByTimeAsync(DEFAULT_OPENING_DEADLINE_MS + 1_000);
    await failing;
    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('failed');
    expect(row.error).toMatch(/took too long to load/i);
    // The guide promises the job log records the opening — the leg-start
    // entry and the timeout entry must both exist (issue #312: zero
    // telemetry for a 3.5-min hang).
    expect(events.some((e) => e.operation === 'openApplicationPage')).toBe(true);
    expect(events.some((e) => e.operation === 'openApplicationPage' && e.type === 'failed')).toBe(true);
    store.close();
  });

  it('honors a custom openingDeadlineMs', async () => {
    vi.useFakeTimers();
    const store = await tmpStore();
    store.enqueue(JOB);
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: () => ({
        title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
      }),
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      launchContext: () => new Promise<BrowserContext>(() => {}),
      openingDeadlineMs: 100
    });
    const failing = agent.processJob(JOB.id);
    await vi.advanceTimersByTimeAsync(101);
    await failing;
    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    expect(store.getByJobId(JOB.id)!.error).toMatch(/took too long to load/i);
    store.close();
  });

  it('does not fire the deadline when the leg completes in time', async () => {
    vi.useFakeTimers();
    const store = await tmpStore();
    store.enqueue(JOB);
    const { page } = fakeQuickPage();
    const agent = makeAgent(store, async () => ({ newPage: async () => page } as unknown as BrowserContext));
    // Fails later at "no form found" (page has no form) — but must NOT fail
    // with the deadline message: the leg itself completed.
    await agent.processJob(JOB.id);
    const row = store.getByJobId(JOB.id)!;
    expect(row.error).not.toMatch(/took too long to load/i);
    store.close();
  });
});

/** Minimal page stub: goto resolves instantly, scrape finds a form with one
 * field so the pipeline proceeds past the OPENING leg (and later steps fail
 * fast with non-deadline errors — the deadline must stay silent). */
function fakeQuickPage(): { page: Page } {
  const stub = {
    count: async () => 1,
    first: () => stub,
    fill: async () => {
      throw new Error('fill stub');
    },
    click: async () => {},
    evaluate: async () => 'input',
    getAttribute: async () => 'text',
    selectOption: async () => {}
  };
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
    locator: (() => stub) as unknown as Page['locator'],
    screenshot: async () => Buffer.from('png'),
    waitForLoadState: (async () => {}) as unknown as Page['waitForLoadState'],
    waitForTimeout: (async () => {}) as unknown as Page['waitForTimeout']
  };
  return { page: page as Page };
}

describe('issue #295 — busy retry surfacing', () => {
  it('recognizes the singleFlight busy rejection by its exact message', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    // Hold the guard with a slow in-flight op, then fire a second one. The
    // busy rejection only surfaces AFTER the prior op settles (singleFlight
    // returns prior.then(reject)), so release the gate before awaiting.
    let releaseGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const agent = makeAgent(store, async () => {
      await gate;
      return { newPage: async () => fakeQuickPage().page } as unknown as BrowserContext;
    });
    const first = agent.processJob(JOB.id);
    store.enqueue({ ...JOB, id: 'j2', url: 'https://apply.workable.com/j/2' });
    const secondPromise = agent.processJob('j2').then(
      () => null,
      (err: Error) => err
    );
    releaseGate();
    const [second] = await Promise.all([secondPromise, first]);
    expect(second).toBeInstanceOf(Error);
    expect(isBusyInFlightError(second!.message)).toBe(true);
    store.close();
  });

  it('does not recognize unrelated errors as busy-in-flight', () => {
    expect(isBusyInFlightError('some other failure')).toBe(false);
    expect(isBusyInFlightError('')).toBe(false);
  });

  it('setNote writes a visible note on a queued row without a state change', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const noted = store.setNote(JOB.id, 'Another application is being processed — this one will follow.');
    expect(noted.state).toBe('queued');
    expect(noted.error).toMatch(/being processed/i);
    // The next real transition clears the note (error column rewritten).
    store.setState(JOB.id, 'failed', 'real failure');
    expect(store.getByJobId(JOB.id)!.error).toBe('real failure');
    store.close();
  });
});
