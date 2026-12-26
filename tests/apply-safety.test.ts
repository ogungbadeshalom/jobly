import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent, agentWindowMatchesJob, DEFAULT_NAVIGATION_TIMEOUT_MS } from '../src/main/apply-agent';
import type { ApplicationRow } from '../src/main/apply-queue';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #23 reproduction: double-submit race, submit-after-navigation,
 * queue stall and stuck transient rows — v2 (Playwright real-Chrome agent).
 *
 * ApplyAgent touches Playwright through browser()/pageForJob(); we inject a
 * fake launchContext via AgentDeps so no real browser runs in CI, and the
 * real fill/submit/state logic runs against a fake page.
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

interface FakePageState {
  clicks: number;
  url: string;
  filled: { id: string; value: string }[];
  failFill: boolean;
  /** PR-F readback: last value locator.fill wrote per selector. */
  lastFill: Record<string, string>;
}

/** Fake Playwright page: counts submit clicks, reports a settable URL. */
function fakePage(opts: { url?: string; gotoDelay?: number } = {}) {
  const state: FakePageState = {
    clicks: 0,
    url: opts.url ?? JOB.url,
    filled: [],
    failFill: false,
    lastFill: {}
  };
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      if (opts.gotoDelay) await new Promise((r) => setTimeout(r, opts.gotoDelay));
      state.url = url;
    }) as unknown as Page['goto'],
    url: () => state.url,
    isClosed: () => false,
    locator: ((_selector: string) => {
      const el = {
        count: async () => 1,
        fill: async (_v: string) => {},
        click: async () => {
          state.clicks += 1;
        },
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {}
      };
      return el as never;
    }) as unknown as Page['locator'],
    evaluate: (async (_fn: unknown, arg?: { kind?: string; sel?: string }) => {
      // PR-F readback contract: fillWithReadback probes field state and runs
      // the native-setter rung through page.evaluate. The fake reports the
      // last locator.fill value for that selector as landed and clean.
      if (arg && arg.kind === 'readback') {
        return {
          found: true,
          value: state.lastFill[arg.sel ?? ''] ?? '',
          selectedLabel: null,
          ariaInvalid: false,
          valid: true,
          alertText: null,
          identity: 'input',
          occludedBy: null
        };
      }
      // #451: the post-submit evidence probe (no arg) — this fake models a
      // page whose submit succeeds with inline confirmation evidence.
      if (
        typeof _fn === 'function' &&
        String(_fn).includes('formPresent')
      ) {
        return {
          url: state.url,
          formPresent: true,
          success: true,
          errors: []
        };
      }
      return {
        ok: true,
        fields: [
          { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
        ],
        submitText: 'Submit'
      };
    }) as unknown as Page['evaluate'],
    screenshot: async () => Buffer.from('png')
  };
  // clickSubmit uses page.locator('form') — route to a clickable form stub
  (page as { locator: unknown }).locator = ((selector: string) => {
    if (selector === 'form') {
      const btn = {
        count: async () => 1,
        first: () => btn,
        click: async () => {
          state.clicks += 1;
        }
      };
      const formStub = {
        count: async () => 1,
        locator: () => btn,
        first: () => formStub
      };
      return formStub as never;
    }
    const stub = {
      count: async () => 1,
      first: () => stub,
      fill: async (v: string) => {
        if (state.failFill) throw new Error('fill failed');
        state.filled.push({ id: selector, value: v });
        state.lastFill[selector] = v;
      },
      click: async () => {
        // A FIELD interaction (the ladder's select-all click, #451's Rung-0
        // fall-through) — never counted as a submit click; only the form's
        // submit button increments state.clicks.
      },
      evaluate: async () => 'input',
      getAttribute: async () => 'text',
      selectOption: async () => {}
    } as never;
    return stub;
  }) as unknown as Page['locator'];
  return { page: page as Page, state };
}

function fakeContext(page: Page): BrowserContext {
  return {
    newPage: async () => page,
    close: async () => {}
  } as unknown as BrowserContext;
}

function makeAgent(store: ApplyStore, ctx: BrowserContext, profileDir?: string) {
  return new ApplyAgent({
    applyStore: store,
    profileDir: profileDir ?? 'X:\\irrelevant',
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
    launchContext: async () => ctx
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
    const { page, state } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    // pre-open the page so submit does not depend on processJob
    (agent as unknown as { page: Page }).page = page;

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
    const { page, state } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    agent.cancel(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('cancelled');
    // the agent page was never used — no clicks, no navigation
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
    const { page, state } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    await agent.submit(JOB.id, { q1: 'Great team and stack.' });
    expect(state.clicks).toBe(1);
    expect(state.filled.some((f) => f.value === 'Great team and stack.')).toBe(true);
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    store.close();
  });

  it('does not click submit when a REQUIRED answer fill fails (r19 gate semantics)', async () => {
    const store = await tmpStore();
    prime(store);
    const { page, state } = fakePage();
    state.failFill = true;
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;
    // r19: the gate partitions failed answers by the scrape's required flags
    // (persisted in the fill plan). q1 is REQUIRED here — its supplied answer
    // did not land, so the submission refuses before any click.
    (agent as unknown as { lastFillPlan: unknown }).lastFillPlan = {
      url: JOB.url,
      fields: [],
      resumePath: null,
      coverLetterPath: null,
      requiredIds: ['q1']
    };

    // Tier 3: the fill failure triggers ONE targeted retry; when the retry
    // also fails the error is needs-human (state still 'failed', submit
    // still never clicked — the original #32 guarantees).
    await expect(agent.submit(JOB.id, { q1: 'x' })).rejects.toThrow(/needs-human/);
    expect(state.clicks).toBe(0);
    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    store.close();
  });

  it('an OPTIONAL answer that fails is narrated and the submission proceeds (r19 gate semantics)', async () => {
    const store = await tmpStore();
    prime(store);
    const { page, state } = fakePage();
    state.failFill = true;
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;
    // r19: q1 is NOT required (empty requiredIds) — its infrastructure
    // failure must not block the submission the user already approved.
    (agent as unknown as { lastFillPlan: unknown }).lastFillPlan = {
      url: JOB.url,
      fields: [],
      resumePath: null,
      coverLetterPath: null,
      requiredIds: []
    };

    await agent.submit(JOB.id, { q1: 'x' });
    expect(state.clicks).toBe(1);
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    store.close();
  });
});

describe('bug 2 — submit after navigation', () => {
  it('refuses to click when the agent page navigated away from the job URL', async () => {
    const store = await tmpStore();
    prime(store);
    const { page, state } = fakePage({ url: 'https://other.example/j2/apply' });
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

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

  // Issue #129 H2: the shell's onStateChange handler calls processNextQueued
  // while the singleFlight guard is still held — the advance must be deferred
  // until the guard releases, or multi-job batches stall after the first job.
  it('defers auto-advance past the singleFlight guard so job 2 starts (issue #129 H2)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.enqueue({ ...JOB, id: 'j2', url: 'https://ats.example/j2/apply' });
    store.enqueue({ ...JOB, id: 'j3', url: 'https://ats.example/j3/apply' });
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    // Wire it exactly like the shell does: a synchronous handler that tries
    // to advance on every state change.
    let running = 0;
    let maxConcurrent = 0;
    let storeOpen = true;
    (agent as unknown as { deps: { onStateChange: () => void } }).deps.onStateChange = () => {
      if (storeOpen) agent.processNextQueued();
    };
    // the fix's deferred advance also fires after the store closes — guard
    // the store rather than the handler so both paths are exercised
    const origQueued = store.queued.bind(store);
    (store as unknown as { queued: () => unknown }).queued = () => (storeOpen ? origQueued() : []);
    const origProcess = agent.processJob.bind(agent);
    (agent as unknown as { processJob: (id: string) => Promise<void> }).processJob = (id: string) => {
      running += 1;
      maxConcurrent = Math.max(maxConcurrent, running);
      return origProcess(id).finally(() => {
        running -= 1;
      });
    };

    await agent.processJob('j1');
    expect(store.getByJobId('j1')!.state).toBe('awaiting-review');
    // The chain must advance one job at a time — never two processJob runs
    // overlapping (pre-fix, the first sync onStateChange fires before the
    // guard is assigned, so every job in the batch started concurrently).
    expect(maxConcurrent).toBe(1);
    // and the batch keeps moving without the user pressing Start again
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(store.getByJobId('j2')!.state).toBe('awaiting-review');
    expect(store.getByJobId('j3')!.state).toBe('awaiting-review');
    // stop the chain before closing — deferred advances would otherwise hit
    // the closed db; drain the already-scheduled setImmediate ticks first
    storeOpen = false;
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    store.close();
  });

  it('chains to the next queued job when the current one reaches a stop state', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.enqueue({ ...JOB, id: 'j2', url: 'https://ats.example/j2/apply' });
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page));

    await agent.processJob('j1'); // reaches awaiting-review
    expect(store.getByJobId('j1')!.state).toBe('awaiting-review');
    // The queue must keep going without the user pressing Start again.
    (agent as unknown as { processNextQueued: () => Promise<void> }).processNextQueued();
    await new Promise((r) => setTimeout(r, 10));
    expect(store.getByJobId('j2')!.state).toBe('awaiting-review');
    store.close();
  });
});

describe('v12 QA blockers', () => {
  // D1: on a LinkedIn auth wall the goto never settles and the agent stalls
  // forever while the recovery sweep keeps flipping the row back to filling.
  it('marks the row failed and narrates when navigation times out (D1)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const { page } = fakePage();
    // goto hangs and rejects with Playwright's timeout error at the deadline
    (page as { goto: unknown }).goto = (async (
      _url: string,
      opts?: { timeout?: number }
    ) => {
      await new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error(`Timeout ${opts?.timeout}ms exceeded.`)),
          (opts?.timeout ?? 30_000)
        )
      );
    }) as unknown as Page['goto'];
    const statuses: string[] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: () => ({
        title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
      }),
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      onStatus: (t) => statuses.push(t),
      launchContext: async () => fakeContext(page),
      navigationTimeoutMs: 50
    });
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    // Issue #112 defect 5: the row error is user-facing friendly copy — it
    // still names the failure class (too-long load), not a raw Playwright
    // timeout string.
    expect(store.getByJobId(JOB.id)!.error).toMatch(/took too long/i);
    store.close();
  });

  it('navigation timeout is ~60s by default (D1)', () => {
    expect(DEFAULT_NAVIGATION_TIMEOUT_MS).toBe(60_000);
  });

  // D3: cancel must work from `filling` — set a flag the apply loop checks
  // between steps, stop work, never reach the form submit.
  it('cancel from filling stops the apply loop before submit and marks cancelled (D3)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const { page, state } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    // Slow the fill loop so cancel lands mid-fill
    let fillCount = 0;
    const origFill = (state as { filled: unknown[] }).filled;
    void origFill;
    const origLocator = page.locator.bind(page);
    (page as { locator: unknown }).locator = ((selector: string) => {
      const stub = origLocator(selector) as { fill: (v: string) => Promise<void> };
      const origFillFn = stub.fill.bind(stub);
      stub.fill = async (v: string) => {
        fillCount += 1;
        if (fillCount === 1) agent.cancel(JOB.id); // cancel between steps
        await origFillFn(v);
      };
      return stub;
    }) as unknown as Page['locator'];

    await agent.processJob(JOB.id);
    // Cancelled mid-fill: never reached awaiting-review, never submitted,
    // and the single-flight lock is released so the chain can continue.
    expect(store.getByJobId(JOB.id)!.state).toBe('cancelled');
    expect(state.clicks).toBe(0);
    expect(agent.isBusy()).toBe(false);
    store.close();
  });

  it('cancel from filling when no processJob is running still marks the row cancelled (D3)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.setState(JOB.id, 'filling');
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    expect(() => agent.cancel(JOB.id)).not.toThrow();
    expect(store.getByJobId(JOB.id)!.state).toBe('cancelled');
    store.close();
  });
});

describe('v2 — Playwright real-Chrome migration', () => {
  it('navigates, scrapes, fills and pauses for review with a data-URL screenshot', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const { page, state } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    const reviews: unknown[] = [];
    (agent as unknown as { deps: { onReview: (p: unknown) => void } }).deps.onReview = (p) =>
      reviews.push(p);

    await agent.processJob(JOB.id);
    expect(state.url).toBe(JOB.url);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    const payload = reviews[0] as { screenshot: string | null };
    expect(payload.screenshot).toMatch(/^data:image\/png;base64,/);
    store.close();
  });

  it('refuses non-http job urls before any navigation', async () => {
    const store = await tmpStore();
    store.enqueue({ ...JOB, url: 'file:///etc/passwd' });
    const { page, state } = fakePage();
    const goto = vi.spyOn(page, 'goto');
    const agent = makeAgent(store, fakeContext(page));

    await agent.processJob(JOB.id);
    expect(goto).not.toHaveBeenCalled();
    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    store.close();
  });

  it('uses the CDP-attach launcher (B1) and its helpers are exported for tests', async () => {
    const agent = new ApplyAgent({
      applyStore: await tmpStore(),
      profileDir: 'X:\\profile',
      getProfile: () => null,
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      launchContext: async () => {
        throw new Error('should not be called');
      }
    });
    // B1 replaced the channel chain with spawn+connectOverCDP; the launcher
    // pieces are exported so tests can verify them without a real browser.
    const mod = await import('../src/main/apply-agent');
    expect(typeof mod.findBrowserExecutable).toBe('function');
    expect(typeof mod.buildCdpLaunchArgs).toBe('function');
    expect(typeof mod.waitForCdpEndpoint).toBe('function');
    void agent;
  });

  it('emits NO chat status lines for the apply stages (issue #102 — modal, not chat)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page));
    const statuses: string[] = [];
    (agent as unknown as { deps: { onStatus?: (s: string) => void } }).deps.onStatus = (s) =>
      statuses.push(s);

    await agent.processJob(JOB.id);
    // The run reached review without a single chat narration line.
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    expect(statuses).toEqual([]);
    store.close();
  });
});
