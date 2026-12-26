import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * PART 2 — THE CAPTCHA FAILSAFE (owner directive): when the captcha cannot
 * be solved autonomously (no key / solver error / timeout), the ROW parks at
 * the review gate as a distinct needs-you state — "CAPTCHA — waiting for
 * you" — with the filled form and review payload PRESERVED (the r25
 * pattern: the owner solves the captcha in the review browser and approves).
 * THE RUN CONTINUES: the queue advances to the next job automatically — one
 * stubborn captcha never stalls the batch. ONE aggregated notification (live
 * or at run end) lists every row waiting on a human captcha click.
 *
 * The failing test per the brief: a run with 3 jobs where job 2's captcha is
 * unsolvable — job 2 parks needs-you, jobs 1/3 complete, one notification
 * lists job 2.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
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
}

function makeFixture(): { fx: Fx; page: Page } {
  const fx: Fx = { gotos: [], fills: [], reviews: [], activities: [] };
  let currentUrl = 'about:blank';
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
      const a = arg as { kind?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') {
        // Every field visible — no hidden-ancestor route in this suite.
        return { present: true, hidden: false };
      }
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('formPresent')) {
        return { url: currentUrl, formPresent: true, success: false, errors: [] };
      }
      if (typeof fn === 'string') {
        // The scrape: job c2's form carries an unsolvable captcha widget.
        const fields =
          currentUrl.includes('/c2/') ? [emailField(), captchaField()] : [emailField()];
        return { ok: true, fields, submitText: 'Submit' };
      }
      if (src.includes('document.title')) return 'Apply — Jobly Fixture';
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
    captchaApiKey: () => null, // no solver key — the captcha is unsolvable
    learnedLookup: () => null,
    onReview: (payload: { jobId: string }) => {
      fx.reviews.push(payload.jobId);
    },
    onStateChange: () => {},
    onActivity: (e: { executionId: string; operation: string; detail?: string }) =>
      fx.activities.push({ executionId: e.executionId, operation: e.operation, detail: e.detail }),
    onBlocker: () => {},
    llmCall: async () => '{"mappings":{}}',
    launchContext: async () =>
      ({ newPage: async () => fxPage, close: async () => {} }) as unknown as BrowserContext
  } as never);
}

async function waitForSettle(store: ApplyStore, ids: readonly string[], deadlineMs: number) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const rows = ids.map((id) => store.getByJobId(id)!);
    if (rows.every((r) => r && r.state !== 'queued' && r.state !== 'filling')) return rows;
    await new Promise((r) => setTimeout(r, 100));
  }
  return ids.map((id) => store.getByJobId(id)!);
}

describe('PART 2 — the captcha failsafe (unsolvable captcha parks needs-you; the run continues)', () => {
  it(
    '3-job run, job 2 unsolvable: job 2 parks needs-you, jobs 1/3 complete, one aggregated notification lists job 2',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture();
      const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-failsafe-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      for (const job of JOBS) store.enqueue(job);
      const agent = makeAgent(store, page, fx);

      await agent.processJob(JOBS[0].id); // the deferred advance drives c2, c3
      const rows = await waitForSettle(store, JOBS.map((j) => j.id), 25_000);

      // Jobs 1 and 3 completed their fill+review park — the run did NOT
      // stall on job 2's captcha.
      expect(rows[0].state).toBe('awaiting-review');
      expect(rows[2].state).toBe('awaiting-review');
      // Job 2 parked at the review gate TOO (the r25 pattern: the filled
      // form + payload stay live/reproducible) — but as a distinct
      // needs-you row carrying the captcha marker.
      expect(rows[1].state).toBe('awaiting-review');
      expect(rows[1].error ?? '').toContain('CAPTCHA — waiting for you');
      // No bleed: jobs 1/3 do NOT carry the captcha marker.
      expect(rows[0].error ?? '').not.toContain('CAPTCHA — waiting for you');
      expect(rows[2].error ?? '').not.toContain('CAPTCHA — waiting for you');

      // The chain advanced THROUGH the parked captcha row: c1 → c2 → c3.
      expect(fx.gotos).toEqual(JOBS.map((j) => j.url));

      // The form/payload preserved: c2's review payload was broadcast (the
      // owner's completion seam) and its email fill landed live.
      expect(fx.reviews).toEqual(JOBS.map((j) => j.id));
      expect(fx.fills.some((f) => f.url === JOBS[1].url && f.value === 'ada@example.com')).toBe(true);

      // ONE aggregated notification listing the waiting row(s).
      const waiting = fx.activities.filter((a) => a.operation === 'captchaWaiting');
      expect(waiting).toHaveLength(1);
      expect(waiting[0].executionId).toBe('c2');
      expect(waiting[0].detail ?? '').toContain('Beta Engineer');
      expect(waiting[0].detail ?? '').not.toContain('Alpha Engineer');

      // The r17 "proceeding without solving" claim is gone — the run no
      // longer pretends it will submit through an unsolved captcha.
      expect(JSON.stringify(fx.activities)).not.toContain('proceeding without solving');

      store.close();
    }
  );
});
