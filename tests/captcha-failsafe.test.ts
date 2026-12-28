import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * THE CAPTCHA FAILSAFE — the owner's FINAL decision (refines the merged
 * #472 needs-you parking): captchas we can't solve → **IGNORE the form, SKIP
 * the job, mark the row "skipped"** — and the run continues to the next job.
 * The row transitions to the `skipped` state with the reason recorded (the
 * captcha class + the evidence), the journal carries it, the run advances.
 * The user sees skipped rows in the ledger with the reason.
 *
 * The failing test per the brief: an unsolvable captcha → the row `skipped`
 * (not needs-you, not failed), the run continues, the reason in the journal.
 *
 * The decision tree (the r31/r32 class detection still governs):
 *  - the class KNOWN + the solve failed (no key, solver error, timeout) →
 *    SKIP now, with the class + the attempt count as the reason;
 *  - the class UNDETERMINED in this render (no anchor, no action config) →
 *    the honest deferral stands — the flow continues; the submit-flow solve
 *    failing later skips THERE (a confirmed unsolvable at submit time);
 *  - no widget extractable at all → the r23 proceed path stands (the
 *    tokenless click, the evidence verdict judges);
 *  - the solve SUCCEEDED → the run proceeds exactly as before.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const JOBS = [
  { id: 'c1', title: 'Alpha Engineer', company: 'Alpha Co', url: 'https://ats.example/c1/apply', source: 'greenhouse' },
  { id: 'c2', title: 'Beta Engineer', company: 'Beta Co', url: 'https://ats.example/c2/apply', source: 'greenhouse' },
  { id: 'c3', title: 'Gamma Engineer', company: 'Gamma Co', url: 'https://ats.example/c3/apply', source: 'greenhouse' }
] as const;

const emailField = () => ({ id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false });
const captchaField = () => ({
  id: 'g-recaptcha-response',
  label: '',
  nameAttr: 'g-recaptcha-response',
  type: 'textarea',
  required: false
});

interface Fx {
  gotos: string[];
  fills: Array<{ url: string; sel: string; value: string }>;
  reviews: string[];
  activities: Array<{ executionId: string; operation: string; detail?: string }>;
  stateChanges: Array<{ jobId: string; state: string; error?: string }>;
  solverResults: Array<'ok' | 'fail'>;
}

/** The captcha fixtures: the fill-time SCRAPE may carry the captcha field
 * (the detection fires at fill time); the live outerHTML render may expose
 * the anchor widget ALWAYS (the fill-time confirmed-unsolvable shape) or
 * only at SUBMIT (the deferred-class shape). */
function makeFixture(opts: {
  fillTimeCaptcha: boolean;
  anchorMode: 'always' | 'submit' | 'never';
  solver: 'ok' | 'fail' | 'none';
}): { fx: Fx; page: Page; setPhase: (p: 'fill' | 'submit') => void } {
  const fx: Fx = {
    gotos: [],
    fills: [],
    reviews: [],
    activities: [],
    stateChanges: [],
    solverResults: []
  };
  let currentUrl = 'about:blank';
  let phase: 'fill' | 'submit' = 'fill';
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      fx.gotos.push(url);
      currentUrl = url;
    }) as unknown as Page['goto'],
    url: () => currentUrl,
    isClosed: () => false,
    close: (async () => {}) as unknown as Page['close'],
    waitForLoadState: (async () => {}) as never,
    waitForTimeout: (async () => {}) as never,
    frames: () => [],
    screenshot: async () => Buffer.from('png'),
    locator: ((_selector: string) => {
      const api = {
        count: async () => 1,
        first: () => api,
        click: async () => {},
        press: async () => {},
        fill: async (v: string) => {
          fx.fills.push({ url: currentUrl, sel: _selector, value: v });
        },
        pressSequentially: async (v: string) => {
          fx.fills.push({ url: currentUrl, sel: _selector, value: v });
        },
        type: async () => {},
        selectOption: async () => {},
        setInputFiles: async () => {},
        evaluate: async () => 'input',
        evaluateAll: async () => [],
        getAttribute: async () => 'text',
        allTextContents: async () => []
      };
      return api as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown, arg: unknown) => {
      if (typeof arg === 'string') {
        // hasInjectedCaptchaToken — the response-field probe passes the field
        // id as a plain string arg. No token ever sits in this fixture's
        // field (the html-string fallback below must NOT answer this probe —
        // a truthy junk response reads as "token present" and suppresses the
        // skip).
        return false;
      }
      const a = arg as { kind?: string; qid?: string; answer?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') return { present: true, hidden: false };
      if (a && typeof a === 'object' && a.kind === 'driftProbe') {
        const last = [...fx.fills].reverse().find((f) => f.sel.includes(a.qid ?? ''));
        return { holds: !!last && last.value === a.answer };
      }
      if (a && typeof a === 'object' && a.kind === 'requiredEmpty') return [];
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('formPresent')) {
        return { url: currentUrl, formPresent: false, success: true, errors: [] };
      }
      if (typeof fn === 'string') {
        const fields = opts.fillTimeCaptcha && currentUrl.includes('/c2/')
          ? [emailField(), captchaField()]
          : [emailField()];
        return { ok: true, fields, submitText: 'Submit' };
      }
      if (src.includes('document.title')) return 'Apply — r42';
      if (src.includes('outerHTML')) {
        const anchorVisible =
          (opts.anchorMode === 'always' || (opts.anchorMode === 'submit' && phase === 'submit')) &&
          currentUrl.includes('/c2/');
        return anchorVisible
          ? '<div class="g-recaptcha" data-sitekey="rk-anchor00000000000000000000000000"></div><iframe src="https://www.recaptcha.net/recaptcha/enterprise/anchor?ar=1&k=rk-anchor00000000000000000000000000" width="256" height="60"></iframe><script>grecaptcha.enterprise.ready(function(){});</script>'
          : '<html><body></body></html>';
      }
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  return { fx, page, setPhase: (p: 'fill' | 'submit') => (phase = p) };
}

function makeAgent(
  store: ApplyStore,
  fxPage: Page,
  fx: Fx,
  opts: { solver: 'ok' | 'fail' | 'none'; key?: string | null }
): ApplyAgent {
  const key = opts.key === undefined ? 'e2ctestkey0000000000000000000000aa' : opts.key;
  if (key) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes('in.php')) {
          fx.solverResults.push(opts.solver);
          return new Response(
            JSON.stringify(opts.solver === 'ok' ? { status: 1, request: 'req1' } : { status: 0, request: 'ERROR_CAPTCHA_UNSOLVABLE' })
          );
        }
        return new Response(
          JSON.stringify(opts.solver === 'ok' ? { status: 1, request: 'TOK' } : { status: 0, request: 'ERROR_CAPTCHA_UNSOLVABLE' })
        );
      }) as unknown as typeof fetch
    );
  }
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com'
    }),
    captchaApiKey: () => key,
    captchaSolverOptions: { pollIntervalMs: 1, deadlineMs: 5_000 },
    learnedLookup: () => null,
    onReview: (payload: { jobId: string }) => {
      fx.reviews.push(payload.jobId);
    },
    onStateChange: (jobId: string, state: string, row?: { error?: string }) => {
      fx.stateChanges.push({ jobId, state, error: row?.error });
    },
    onCaptchaSolved: (solver: 'local' | '2captcha', jobId: string) => {
      fx.activities.push({ executionId: jobId, operation: 'captchaSolved', detail: 'budget: ' + solver });
    },
    onActivity: (e: { executionId: string; operation: string; detail?: string }) =>
      fx.activities.push({ executionId: e.executionId, operation: e.operation, detail: e.detail }),
    onBlocker: () => {},
    llmCall: async () => '{"mappings":{}}',
    evidenceReprobeDelayMs: 1,
    launchContext: async () =>
      ({ newPage: async () => fxPage, close: async () => {} }) as unknown as BrowserContext
  } as never);
}

async function waitForSettle(store: ApplyStore, ids: readonly string[], deadlineMs: number) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const rows = ids.map((id) => store.getByJobId(id)!);
    if (rows.every((r) => r && r.state !== 'queued' && r.state !== 'filling')) return rows;
    await new Promise((r) => setTimeout(r, 50));
  }
  return ids.map((id) => store.getByJobId(id)!);
}

describe('the captcha failsafe — the owner skip decision', () => {
  it(
    '3-job run, job 2\u2019s captcha unsolvable (no key): job 2 SKIPPED with the reason, jobs 1/3 complete, the run advances',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture({ fillTimeCaptcha: true, anchorMode: 'never', solver: 'none' });
      const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-skip-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      for (const job of JOBS) store.enqueue(job);
      const agent = makeAgent(store, page, fx, { solver: 'none', key: null });

      await agent.processJob(JOBS[0].id);
      const rows = await waitForSettle(store, JOBS.map((j) => j.id), 25_000);

      // Jobs 1 and 3 completed their fill+review park — the run continued.
      expect(rows[0].state).toBe('awaiting-review');
      expect(rows[2].state).toBe('awaiting-review');
      // Job 2: SKIPPED — not needs-you, not failed.
      expect(rows[1].state).toBe('skipped');
      // The reason is recorded on the row (the ledger shows it): the captcha
      // class + the evidence.
      expect(rows[1].error ?? '').toContain('captcha');
      expect(rows[1].error ?? '').toContain('unsolvable');
      // The state change was broadcast (the journal wiring carries it).
      const skipChange = fx.stateChanges.find((c) => c.jobId === 'c2' && c.state === 'skipped');
      expect(skipChange?.state).toBe('skipped');
      // The run advanced THROUGH the skipped row: c1 → c2 → c3.
      expect(fx.gotos).toEqual(JOBS.map((j) => j.url));
      // The r42 wording: no needs-you parking for captchas anymore.
      expect(JSON.stringify(fx.activities)).not.toContain('CAPTCHA — waiting for you');

      store.close();
    }
  );

  it(
    'a solver failure WITH a key also skips (the class + the attempts in the reason)',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture({ fillTimeCaptcha: true, anchorMode: 'always', solver: 'fail' });
      const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-skip-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      store.enqueue(JOBS[1]);
      const agent = makeAgent(store, page, fx, { solver: 'fail' });

      await agent.processJob(JOBS[1].id);
      const row = store.getByJobId(JOBS[1].id)!;
      expect(row.state).toBe('skipped');
      expect(row.error ?? '').toContain('unsolvable');
      expect(fx.solverResults.length).toBeGreaterThan(0); // the solver WAS tried
      store.close();
    }
  );

  it(
    'a SOLVED captcha never skips — the run proceeds to the review gate',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture({ fillTimeCaptcha: true, anchorMode: 'always', solver: 'ok' });
      const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-skip-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      store.enqueue(JOBS[1]);
      const agent = makeAgent(store, page, fx, { solver: 'ok' });

      await agent.processJob(JOBS[1].id);
      const row = store.getByJobId(JOBS[1].id)!;
      expect(row.state).toBe('awaiting-review'); // the token was injected; the gate reached
      expect(fx.reviews).toContain('c2');
      // The budget split: the solve is reported with the solver that
      // produced the token and the job it solved for.
      const solvedEv = fx.activities.find((a) => a.operation === 'captchaSolved');
      expect(solvedEv?.detail ?? '').toContain('2captcha');
      expect(fx.solverResults).toContain('ok');
      store.close();
    }
  );

  it(
    'the deferred class failing at the SUBMIT flow skips there (a confirmed unsolvable at submit time)',
    { timeout: 30_000 },
    async () => {
      // The fill-time render has NO captcha field (the class is undetermined
      // — the deferral); the submit-time render exposes the anchor, and the
      // solver FAILS on it → the confirmed unsolvable at submit → skipped.
      const { fx, page, setPhase } = makeFixture({ fillTimeCaptcha: true, anchorMode: 'submit', solver: 'fail' });
      const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-skip-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      store.enqueue(JOBS[1]);
      const agent = makeAgent(store, page, fx, { solver: 'fail' });

      await agent.processJob(JOBS[1].id); // parks (the deferral — no evidence)
      expect(store.getByJobId(JOBS[1].id)!.state).toBe('awaiting-review');
      // The lazy render: the anchor widget appears only in the submit flow.
      setPhase('submit');
      await agent.submit(JOBS[1].id);
      await new Promise((r) => setTimeout(r, 100));

      const row = store.getByJobId(JOBS[1].id)!;
      expect(row.state).toBe('skipped');
      expect(row.error ?? '').toContain('unsolvable');
      store.close();
    }
  );
});
