import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { extractCaptchaWidget, solveCaptcha } from '../src/main/captcha-solver';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * r31 — the widget-CLASS fix (the r21 diagnosis, spec recorded on #434).
 *
 * THE MEASURED FACT: Ashby's/Joko's widget is a VISIBLE reCAPTCHA ENTERPRISE
 * CHECKBOX — the anchor iframe www.recaptcha.net/recaptcha/enterprise/anchor
 * ?ar=1&k=<sitekey> at 256×60 + the bframe challenge; grecaptcha.enterprise
 * API; renders LAZILY AT SUBMIT TIME. The product submitted a score-based v3
 * job for it → 2Captcha workers returned ERROR_CAPTCHA_UNSOLVABLE (consistent
 * across r19/r20/r21-diag). A widget-CLASS mismatch, not a tier failure.
 *
 * THE FIX under test:
 *  1. a visible anchor iframe (recaptcha.net|google.com …/anchor) classifies
 *     CHECKBOX → the job must be the enterprise checkbox class (enterprise=1,
 *     pageurl = the form url, the sitekey) — NEVER the v3 score job;
 *  2. a score-based config (action/min_score present, no anchor) = v3 → the
 *     existing v3 job;
 *  3. the LAZY render: at fill time the anchor is absent and the class is
 *     undetermined (enterprise, no action, no anchor) — NO v3 job is sent;
 *     the classification/extraction runs in the SUBMIT flow, where the
 *     lazy-rendered anchor makes the widget classifiable.
 */

const SITEKEY = '6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ'; // the measured universal key (public)
const FORM_URL = 'https://jobs.ashbyhq.com/joko/apply';

/** The MEASURED submit-time page: enterprise handle + config blob + the
 * RENDERED anchor checkbox (256×60) + the bframe challenge iframe. */
const SUBMIT_HTML = [
  '<script src="https://www.recaptcha.net/recaptcha/enterprise.js?render=' + SITEKEY + '"></script>',
  '<script>grecaptcha.enterprise.ready(function(){});</script>',
  '<script>window.__ASHBY_CONFIG__ = {"recaptchaUniversalSiteKey":"' + SITEKEY + '"};</script>',
  '<div class="recaptcha-checkbox" role="checkbox" aria-checked="false" tabindex="0"></div>',
  '<iframe src="https://www.recaptcha.net/recaptcha/enterprise/anchor?ar=1&k=' + SITEKEY + '" width="256" height="60" frameborder="0"></iframe>',
  '<iframe src="https://www.recaptcha.net/recaptcha/enterprise/bframe?ar=1&k=' + SITEKEY + '" title="recaptcha challenge" frameborder="0"></iframe>'
].join('\n');

/** The MEASURED fill-time page: the same config blob + enterprise handle, but
 * NO rendered widget (lazy — the anchor appears only in the submit flow). */
const FILL_HTML = SUBMIT_HTML
  .split('\n')
  .filter((line) => !/anchor\?|bframe\?|recaptcha-checkbox/.test(line))
  .join('\n');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

/** ── 1. Classification ────────────────────────────────────────────────── */

describe('r31 — widget-class extraction (r21-diag)', () => {
  it('a rendered enterprise anchor iframe classifies CHECKBOX — never the v3 score job', () => {
    const w = extractCaptchaWidget(SUBMIT_HTML);
    expect(w).not.toBeNull();
    expect(w!.kind).toBe('recaptcha');
    expect(w!.sitekey).toBe(SITEKEY);
    expect(w!.checkbox).toBe(true);
    expect(w!.enterprise).toBe(true);
    // The measured mismatch: this widget got recaptchaV3 → the v3 score job
    // → ERROR_CAPTCHA_UNSOLVABLE. A checkbox widget must never carry it.
    expect(w!.recaptchaV3).toBeFalsy();
  });

  it('the fill-time render (no anchor yet) does NOT inherit the v3 classification from the config blob', () => {
    const w = extractCaptchaWidget(FILL_HTML);
    expect(w).not.toBeNull();
    expect(w!.enterprise).toBe(true);
    // The old v3ish inference (enterprise + config blob ⇒ v3) is exactly the
    // bug — without score evidence the class stays undetermined.
    expect(w!.recaptchaV3).toBeFalsy();
    expect(w!.checkbox).toBeFalsy();
  });

  it('a score-based config (action present, no anchor) still classifies v3 — the existing v3 job', () => {
    const html =
      '<script src="https://www.google.com/recaptcha/enterprise.js?render=' + SITEKEY + '"></script>' +
      '<script>grecaptcha.enterprise.execute("' + SITEKEY + '", {action: "apply_submit"});</script>' +
      '"recaptchaUniversalSiteKey":"' + SITEKEY + '"';
    const w = extractCaptchaWidget(html);
    expect(w).not.toBeNull();
    expect(w!.recaptchaV3).toBe(true);
    expect(w!.enterprise).toBe(true);
    expect(w!.action).toBe('apply_submit');
    expect(w!.checkbox).toBeFalsy();
  });
});

/** ── 2. The job shape ─────────────────────────────────────────────────── */

describe('r31 — the 2Captcha job must match the widget class', () => {
  it('a checkbox widget sends the ENTERPRISE CHECKBOX job: enterprise=1, the form url, NO version=v3, NO min_score', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('in.php')) return new Response(JSON.stringify({ status: 1, request: 'req1' }));
      return new Response(JSON.stringify({ status: 1, request: 'TOKCB' }));
    }) as unknown as typeof fetch;
    const token = await solveCaptcha({
      apiKey: 'e2ctestkey0000000000000000000000aa',
      kind: 'recaptcha',
      sitekey: SITEKEY,
      pageUrl: FORM_URL,
      enterprise: true,
      checkbox: true,
      pollIntervalMs: 1,
      deadlineMs: 5_000,
      fetchImpl
    });
    expect(token).toBe('TOKCB');
    const inphp = calls.find((c) => c.includes('in.php'))!;
    const params = new URL(inphp).searchParams;
    expect(params.get('googlekey')).toBe(SITEKEY);
    expect(params.get('enterprise')).toBe('1');
    // The r21-diag note: the job's pageurl must match the REAL page — the
    // anchor iframe's host (www.recaptcha.net) is the WIDGET's host, not the
    // page's; the form url is what goes out.
    expect(params.get('pageurl')).toBe(FORM_URL);
    // The class mismatch the workers kept rejecting: a score-based v3 job.
    expect(params.get('version')).toBeNull();
    expect(params.get('action')).toBeNull();
    expect(params.get('min_score')).toBeNull();
  });
});

/** ── 3+4. The agent flow: fill-time deferral, submit-flow solve ───────── */
// r32: these tests exercise the RENDER-EVIDENCE path on an UNKNOWN ATS
// flavor (no override-table entry — the honest no-guess refusal and the
// lazy-render anchor classification live there). The Ashby flavor itself is
// pinned by the per-ATS override (tests/captcha-ats-override.test.ts).
const JOB = {
  id: 'j31',
  title: 'Senior Software Engineer',
  company: 'Unk',
  url: 'https://ats.example/j31/apply',
  source: 'unknown'
};

interface Fx {
  events: string[];
  inphpParams: string[];
  activities: Array<{ operation: string; detail?: string }>;
  /** r8: every fill landing (the selector + the value) — the drift sweep's
   * probe asks whether a field holds its expected value. */
  fills: Array<{ sel: string; value: string }>;
}

function makeFixture(pageUrl: string): { fx: Fx; page: Page; setPhase: (p: 'fill' | 'submit') => void } {
  const fx: Fx = { events: [], inphpParams: [], activities: [], fills: [] };
  let phase: 'fill' | 'submit' = 'fill';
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
        fill: async (v: string) => {
          fx.events.push('fill');
          fx.fills.push({ sel: _selector, value: v });
        },
        pressSequentially: async (v: string) => {
          fx.events.push('fill');
          fx.fills.push({ sel: _selector, value: v });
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
        // hasInjectedCaptchaToken — the response-field probe (r32): the
        // field id arrives as a plain string arg.
        fx.events.push('tokenProbe');
        return injectedToken !== '';
      }
      const a = arg as { kind?: string; fieldId?: string; qid?: string; answer?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') {
        return { present: true, hidden: false };
      }
      if (a && typeof a === 'object' && a.kind === 'driftProbe') {
        // The r8 drift sweep's probe: does the field hold the expected
        // value? The fixture records every fill landing (sel + value); the
        // probe's qid matches the field-selector string the fill used.
        const last = [...fx.fills].reverse().find((f) => f.sel.includes(a.qid ?? ''));
        return { holds: !!last && last.value === a.answer };
      }
      if (a && typeof a === 'object' && typeof a.fieldId === 'string') {
        // injectCaptchaToken — the token landed (the response textarea exists
        // once the widget rendered).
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
      // The live outerHTML probes (the fill-time captcha check AND the
      // submit-flow classification): the LAZY render — the anchor exists
      // only in the submit phase.
      if (src.includes('outerHTML')) {
        fx.events.push(`html:${phase}`);
        return phase === 'submit' ? SUBMIT_HTML : FILL_HTML;
      }
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  return { fx, page: page as Page, setPhase: (p: 'fill' | 'submit') => (phase = p) };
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

describe('r31 — the agent flow (fill-time deferral → submit-flow solve)', () => {
  it('at fill time the ambiguous enterprise class (no anchor, no action) sends NO v3 job — the run defers', async () => {
    const { fx, page } = makeFixture(JOB.url);
    const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-class-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    store.enqueue(JOB);
    stubSolverFetch(fx);
    const agent = makeAgent(store, page, fx);

    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    // The old code submitted a v3 score job here (~157-180s →
    // ERROR_CAPTCHA_UNSOLVABLE). No job must go out while the class is
    // undetermined.
    expect(fx.events.filter((e) => e === 'inphp')).toHaveLength(0);
    // The deferral is narrated, never silent.
    expect(fx.activities.some((a) => a.operation === 'captchaClassDeferred')).toBe(true);
    store.close();
  });

  it('the submit flow classifies the lazy-rendered anchor and solves the enterprise checkbox BEFORE the click', async () => {
    const { fx, page, setPhase } = makeFixture(JOB.url);
    const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-class-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    store.enqueue(JOB);
    stubSolverFetch(fx);
    const agent = makeAgent(store, page, fx);

    await agent.processJob(JOB.id); // parks; no solve (the deferral)
    expect(fx.events.filter((e) => e === 'inphp')).toHaveLength(0);

    // The lazy render: the widget exists only in the submit flow.
    setPhase('submit');
    await agent.submit(JOB.id);
    await new Promise((r) => setTimeout(r, 100));

    // The row submitted — the form accepted (evidence: form gone + success).
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    // ONE enterprise-checkbox job went out — before the click.
    expect(fx.events.filter((e) => e === 'inphp')).toHaveLength(1);
    const clickIdx = fx.events.lastIndexOf('click'); // the SUBMIT click — the sweep's field-level rung clicks may precede it
    const inphpIdx = fx.events.indexOf('inphp');
    expect(inphpIdx).toBeGreaterThan(-1);
    expect(clickIdx).toBeGreaterThan(-1);
    expect(inphpIdx).toBeLessThan(clickIdx);
    const params = fx.inphpParams[0]!;
    expect(params.enterprise).toBe('1');
    expect(params.googlekey).toBe(SITEKEY);
    expect(params.pageurl).toBe(JOB.url);
    expect(params.version).toBeUndefined();
    expect(params.min_score).toBeUndefined();
    // The token was injected into the live widget before the click.
    expect(fx.events.filter((e) => e === 'inject')).toHaveLength(1);
    expect(fx.events.indexOf('inject')).toBeLessThan(clickIdx);
    store.close();
  });
});
