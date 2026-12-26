import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { ATS_CAPTCHA_CLASS_OVERRIDES } from '../src/main/captcha-solver';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * r32 — the per-ATS job-class override (the r25b measured spec, #434).
 *
 * THE MEASURED GAP: the render-evidence-based widget-class detection cannot
 * classify Ashby's enterprise widget — this render variant provides NO class
 * evidence in the DOM (no anchor-checkbox marker, no action/min_score), so
 * the honest refusal fired at BOTH fill and submit time and the click went
 * out tokenless (the r25b row: unknown-submit, honest). But the r21diag CDP
 * measurement proved the widget class is PER-SITE CONSTANT: Ashby forms are
 * ALWAYS the enterprise checkbox (the 256×60 anchor iframe, the
 * grecaptcha.enterprise API).
 *
 * THE FIX under test: a per-ATS job-class override TABLE (data, like the
 * ats-resolver selector maps) — a known-ATS flavor pins the job class,
 * bypassing the render-evidence detection. The render-evidence detection
 * stays the fallback for UNKNOWN flavors (the honest no-guess refusal
 * stays). A token already sitting in the response field is never re-solved
 * (the fill-time solve must not repeat at submit time).
 */

const SITEKEY = '6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ'; // the measured universal key (public)
const ASHBY_URL = 'https://jobs.ashbyhq.com/joko/apply';

/** The r25b render variant: the enterprise handle + the config blob, and
 * NOTHING else — no anchor, no action, no min_score. This is the render
 * where the class detection honestly cannot classify. */
const R25B_HTML = [
  '<script src="https://www.recaptcha.net/recaptcha/enterprise.js?render=' + SITEKEY + '"></script>',
  '<script>grecaptcha.enterprise.ready(function(){});</script>',
  '<script>window.__ASHBY_CONFIG__ = {"recaptchaUniversalSiteKey":"' + SITEKEY + '"};</script>'
].join('\n');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

/** ── The override table is data ───────────────────────────────────────── */

describe('r32 — the per-ATS override table is data', () => {
  it('Ashby pins the enterprise checkbox class (a data entry, not code)', () => {
    expect(ATS_CAPTCHA_CLASS_OVERRIDES.ashby).toEqual({
      kind: 'recaptcha',
      checkbox: true,
      enterprise: true
    });
  });
});

/** ── The agent flow ───────────────────────────────────────────────────── */

const ASHBY_JOB = {
  id: 'j32a',
  title: 'Senior Software Engineer',
  company: 'Joko',
  url: ASHBY_URL,
  source: 'ashby'
};
const UNKNOWN_JOB = {
  id: 'j32u',
  title: 'Engineer',
  company: 'Unk',
  url: 'https://ats.example/j31/apply',
  source: 'unknown'
};

interface Fx {
  events: string[];
  inphpParams: Array<Record<string, string | undefined>>;
  activities: Array<{ operation: string; detail?: string }>;
}

function makeFixture(pageUrl: string): { fx: Fx; page: Page } {
  const fx: Fx = { events: [], inphpParams: [], activities: [] };
  let injectedToken = '';
  const page: Partial<Page> = {
    goto: (async () => {
      fx.events.push('goto');
    }) as unknown as Page['goto'],
    url: () => pageUrl,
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
        click: async () => {
          fx.events.push('click');
        },
        press: async () => {},
        fill: async () => {
          fx.events.push('fill');
        },
        pressSequentially: async () => {
          fx.events.push('fill');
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
        // hasInjectedCaptchaToken — the response-field probe passes the
        // field id as a plain string arg.
        fx.events.push('tokenProbe');
        return injectedToken !== '';
      }
      const a = arg as { kind?: string; fieldId?: string; captchaKind?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') {
        return { present: true, hidden: false };
      }
      if (a && typeof a === 'object' && typeof a.fieldId === 'string') {
        // injectCaptchaToken — the token landed in the response field.
        injectedToken = 'TOKCB';
        fx.events.push('inject');
        return true;
      }
      if (a && typeof a === 'object' && a.kind === 'requiredEmpty') return [];
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('formPresent')) {
        return { url: pageUrl, formPresent: false, success: true, errors: [] };
      }
      if (typeof fn === 'string') {
        return {
          ok: true,
          fields: [{ id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }],
          submitText: 'Submit'
        };
      }
      if (src.includes('document.title')) return 'Apply — Joko';
      // The live outerHTML probes: the r25b render variant — the SAME
      // evidence-free html at fill time AND submit time.
      if (src.includes('outerHTML')) {
        fx.events.push('html');
        return R25B_HTML;
      }
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  return { fx, page: page as Page };
}

function makeAgent(store: ApplyStore, fxPage: Page, fx: Fx): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com'
    }),
    captchaApiKey: () => 'e2ctestkey0000000000000000000000aa',
    captchaSolverOptions: { pollIntervalMs: 1, deadlineMs: 5_000 },
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onActivity: (e: { operation: string; detail?: string }) =>
      fx.activities.push({ operation: e.operation, detail: e.detail }),
    onBlocker: () => {},
    llmCall: async () => '{"mappings":{}}',
    launchContext: async () =>
      ({ newPage: async () => fxPage, close: async () => {} }) as unknown as BrowserContext
  } as never);
}

function stubSolverFetch(fx: Fx): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.includes('in.php')) {
        fx.events.push('inphp');
        fx.inphpParams.push(Object.fromEntries(new URL(u).searchParams));
        return new Response(JSON.stringify({ status: 1, request: 'req1' }));
      }
      fx.events.push('resphp');
      return new Response(JSON.stringify({ status: 1, request: 'TOKCB' }));
    }) as unknown as typeof fetch
  );
}

describe('r32 — the override pins the Ashby job class; unknown flavors keep the refusal', () => {
  it(
    'an Ashby-form run with NO DOM class evidence submits the RecaptchaV2Enterprise job via the override — and does not re-solve at submit time',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture(ASHBY_URL);
      const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-override-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      store.enqueue(ASHBY_JOB);
      stubSolverFetch(fx);
      const agent = makeAgent(store, page, fx);

      // The r25b gap: this render has no class evidence, yet the fill-time
      // detection must now submit the pinned enterprise-checkbox job.
      await agent.processJob(ASHBY_JOB.id);
      expect(store.getByJobId(ASHBY_JOB.id)!.state).toBe('awaiting-review');
      expect(fx.events.filter((e) => e === 'inphp')).toHaveLength(1);
      const params = fx.inphpParams[0]!;
      expect(params.googlekey).toBe(SITEKEY);
      expect(params.enterprise).toBe('1');
      expect(params.pageurl).toBe(ASHBY_URL);
      // RecaptchaV2Enterprise: NO score-job parameters.
      expect(params.version).toBeUndefined();
      expect(params.action).toBeUndefined();
      expect(params.min_score).toBeUndefined();
      // The token landed before the review park.
      expect(fx.events.filter((e) => e === 'inject')).toHaveLength(1);
      // NO honest-refusal line — the override resolved the class.
      expect(fx.activities.some((a) => a.operation === 'captchaClassDeferred')).toBe(false);

      // The submit flow: the token already sits in the response field —
      // no second 2Captcha job, the click goes out with it.
      await agent.submit(ASHBY_JOB.id);
      await new Promise((r) => setTimeout(r, 100));
      expect(fx.events.filter((e) => e === 'inphp')).toHaveLength(1);
      expect(fx.events.filter((e) => e === 'inject')).toHaveLength(1);
      const clickIdx = fx.events.indexOf('click');
      expect(clickIdx).toBeGreaterThan(fx.events.indexOf('inject'));
      expect(store.getByJobId(ASHBY_JOB.id)!.state).toBe('submitted');

      store.close();
    }
  );

  it(
    'the SAME evidence-free render on an UNKNOWN ATS keeps the honest no-guess refusal',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture(UNKNOWN_JOB.url);
      const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-override-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      store.enqueue(UNKNOWN_JOB);
      stubSolverFetch(fx);
      const agent = makeAgent(store, page, fx);

      await agent.processJob(UNKNOWN_JOB.id);
      expect(store.getByJobId(UNKNOWN_JOB.id)!.state).toBe('awaiting-review');
      // No override for the unknown flavor — no job on a guess.
      expect(fx.events.filter((e) => e === 'inphp')).toHaveLength(0);
      expect(fx.activities.some((a) => a.operation === 'captchaClassDeferred')).toBe(true);

      store.close();
    }
  );
});
