import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { fingerprintAts } from '../src/main/ats-recipes';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * PART 1 — CONTINUOUS MULTI-JOB STABILITY (the endurance path): single-job
 * runs are proven per-ATS; the SEAMS between jobs in one continuous session
 * are not. Four jobs across three ATS classes run BACK-TO-BACK through one
 * agent (the #129 deferred chain advance), and the between-job seams are
 * measured:
 *
 *  1. the chain survives 4 consecutive review-gate parks — every job reaches
 *     awaiting-review, none stuck queued/filling;
 *  2. NO state bleed: each job's fills landed on its OWN form's selectors —
 *     the fill log attributes every landing to the job whose page was open;
 *  3. NO attribution bleed: each job's destination url is its own;
 *  4. the browser/page is REUSED across the sequence (one newPage for the
 *     whole run — no respin per job);
 *  5. the plan bookkeeping tracks the newest job (lastFillPlan = e4's).
 *
 * The fixtures encode the MEASURED per-ATS anatomy from the canary rounds:
 * greenhouse (visible form, typing path), recruitee (fields hidden behind a
 * display:none ancestor → the r29 native-setter commit), ashby (visible
 * uuid-keyed form).
 */

const GH_FIELDS = [
  { id: 'job_application[first_name]', label: 'First Name', nameAttr: 'job_application[first_name]', type: 'text', required: false },
  { id: 'job_application[email]', label: 'Email Address', nameAttr: 'job_application[email]', type: 'email', required: false }
];
const REC_FIELDS = [
  { id: 'candidate.name', label: 'First Name', nameAttr: 'candidate.name', type: 'text', required: false },
  { id: 'candidate.email', label: 'Email Address', nameAttr: 'candidate.email', type: 'email', required: false }
];
const ASH_FIELDS = [
  { id: '_systemfield_name', label: 'First Name', nameAttr: '_systemfield_name', type: 'text', required: false },
  { id: '_systemfield_email', label: 'Email Address', nameAttr: '_systemfield_email', type: 'email', required: false }
];

const JOBS = [
  { id: 'e1', title: 'GH Engineer', company: 'GH Co', url: 'https://boards.greenhouse.io/j/1', source: 'greenhouse' },
  { id: 'e2', title: 'Recruitee Engineer', company: 'Rec Co', url: 'https://acme.recruitee.com/o/2', source: 'recruitee' },
  { id: 'e3', title: 'Ashby Engineer', company: 'Ash Co', url: 'https://jobs.ashbyhq.com/j/3', source: 'ashby' },
  { id: 'e4', title: 'GH Engineer II', company: 'GH Co 2', url: 'https://boards.greenhouse.io/j/4', source: 'greenhouse' }
] as const;

const fieldsFor = (url: string): typeof GH_FIELDS =>
  url.includes('recruitee.com') ? REC_FIELDS : url.includes('ashbyhq.com') ? ASH_FIELDS : GH_FIELDS;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Fx {
  newPageCalls: number;
  gotos: string[];
  /** Every fill/sync landing: {page url, target selector, value, route}. */
  landings: Array<{ url: string; sel: string; value: string; route: 'type' | 'native' }>;
}

function makeFixture(): { fx: Fx; page: Page } {
  const fx: Fx = { newPageCalls: 0, gotos: [], landings: [] };
  const dom = new JSDOM(
    `<html><body>
      <form data-ats="greenhouse">
        <input name="job_application[first_name]"><input name="job_application[email]">
        <button type="submit">Submit</button>
      </form>
      <div style="display:none">
        <form data-ats="recruitee">
          <input name="candidate.name"><input name="candidate.email">
          <button type="submit">Submit</button>
        </form>
      </div>
      <form data-ats="ashby">
        <input name="_systemfield_name"><input name="_systemfield_email">
        <button type="submit">Submit</button>
      </form>
    </body></html>`
  );
  let currentUrl = 'about:blank';
  const doc = dom.window.document;
  /** Honest geometric check under jsdom: hidden ⇔ a display:none ancestor
   * (jsdom has no layout — the ancestor walk IS the measured anatomy). */
  const isHidden = (sel: string): boolean => {
    let el: Element | null = doc.querySelector(sel);
    if (!el) return false;
    while (el) {
      const style = (el as HTMLElement).getAttribute?.('style') ?? '';
      if (/display\s*:\s*none/i.test(style)) return true;
      el = el.parentElement;
    }
    return false;
  };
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
      const el = doc.querySelector(_selector) as HTMLElement | null;
      const api = {
        count: async () => (el ? 1 : 0),
        first: () => api,
        click: async () => {},
        press: async () => {},
        fill: async (v: string) => {
          if (el) {
            fx.landings.push({ url: currentUrl, sel: _selector, value: v, route: 'type' });
            (el as HTMLInputElement).value = v;
          }
        },
        pressSequentially: async (v: string) => {
          if (el) {
            fx.landings.push({ url: currentUrl, sel: _selector, value: v, route: 'type' });
            (el as HTMLInputElement).value = v;
          }
        },
        type: async (v: string) => {
          if (el) (el as HTMLInputElement).value = v;
        },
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
      const a = arg as { kind?: string; sel?: string; value?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') {
        const sel = String(a.sel ?? '');
        const present = !!doc.querySelector(sel);
        return { present, hidden: present && isHidden(sel) };
      }
      if (a && typeof a === 'object' && a.kind === 'managedSync') {
        const el = doc.querySelector(String(a.sel ?? '')) as HTMLInputElement | null;
        if (!el) return false;
        el.value = String(a.value ?? '');
        el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        fx.landings.push({ url: currentUrl, sel: String(a.sel), value: String(a.value), route: 'native' });
        return true;
      }
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('formPresent')) {
        return { url: currentUrl, formPresent: true, success: false, errors: [] };
      }
      if (typeof fn === 'string') {
        // The scrape: each job's page exposes only its own form's fields.
        return { ok: true, fields: fieldsFor(currentUrl), submitText: 'Submit' };
      }
      if (src.includes('document.title')) return 'Apply — Jobly Fixture';
      // Other probes (readiness, hop, readback) tolerate the html-string
      // response (the proven captcha-flow fixture pattern).
      return doc.documentElement.outerHTML;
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
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onActivity: () => {},
    onBlocker: () => {},
    llmCall: async () => '{"mappings":{}}',
    launchContext: async () => ({
      newPage: async () => {
        fx.newPageCalls += 1;
        return fxPage;
      },
      close: async () => {}
    }) as unknown as BrowserContext
  } as never);
}

/** Poll until every job settles out of queued/filling or the deadline hits. */
async function waitForSettle(store: ApplyStore, ids: readonly string[], deadlineMs: number) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const rows = ids.map((id) => store.getByJobId(id)!);
    if (rows.every((r) => r && r.state !== 'queued' && r.state !== 'filling')) return rows;
    await new Promise((r) => setTimeout(r, 100));
  }
  return ids.map((id) => store.getByJobId(id)!);
}

describe('PART 1 — continuous multi-job endurance (4 jobs, 3 ATS classes, one session)', () => {
  it(
    'the chain parks 4 back-to-back jobs with no fill/attribution bleed and one reused browser page',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture();
      const dir = mkdtempSync(join(tmpdir(), 'jobly-endurance-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      for (const job of JOBS) store.enqueue(job);
      const agent = makeAgent(store, page, fx);

      await agent.processJob(JOBS[0].id); // the #129 deferred advance drives 2..4
      const rows = await waitForSettle(store, JOBS.map((j) => j.id), 25_000);

      // 1. the chain survived: every job reached the review gate — none
      //    stuck queued/filling, none failed.
      for (const [i, r] of rows.entries()) {
        expect(r.state, `job ${JOBS[i].id} stuck in ${r.state}`).toBe('awaiting-review');
      }
      expect(fx.gotos).toHaveLength(4); // every job got its own navigation

      // 2. NO fill bleed: every landing is attributed to the page (job) that
      //    was open, and each job filled ONLY its own form's selectors.
      const selectorsOf: Record<string, string[]> = {
        e1: ['job_application[first_name]', 'job_application[email]'],
        e2: ['candidate.name', 'candidate.email'],
        e3: ['_systemfield_name', '_systemfield_email'],
        e4: ['job_application[first_name]', 'job_application[email]']
      };
      for (const landing of fx.landings) {
        const job = JOBS.find((j) => j.url === landing.url)!;
        const own = selectorsOf[job.id].some((s) => landing.sel.includes(s));
        expect(own, `landing ${landing.sel} on ${job.id}'s page is another form's field`).toBe(true);
      }
      // Every job actually landed its own two fields.
      for (const job of JOBS) {
        for (const s of selectorsOf[job.id]) {
          expect(
            fx.landings.some((l) => l.url === job.url && l.sel.includes(s) && l.value !== ''),
            `${job.id} never landed ${s}`
          ).toBe(true);
        }
      }
      // The recruitee landings came through the NATIVE commit (the r29
      // hidden-ancestor route), the visible forms through the typing path.
      expect(fx.landings.filter((l) => l.url === JOBS[1].url).every((l) => l.route === 'native')).toBe(true);
      expect(fx.landings.filter((l) => l.url === JOBS[0].url).every((l) => l.route === 'type')).toBe(true);

      // 3. NO attribution bleed: each job's destination is its own url.
      for (const job of JOBS) {
        expect(agent.destinationUrl(job.id)).toBe(job.url);
      }
      expect(fingerprintAts(agent.destinationUrl('e2')!)).toBe('recruitee');
      expect(fingerprintAts(agent.destinationUrl('e3')!)).toBe('ashby');

      // 4. the browser/page REUSED — one newPage for the whole run.
      expect(fx.newPageCalls).toBe(1);

      // 5. the plan bookkeeping tracks the NEWEST job (e4's greenhouse
      //    fields, not a stale earlier plan).
      const plan = (agent as unknown as { lastFillPlan: { fields: Array<{ id: string }> } }).lastFillPlan;
      expect(plan.fields.map((f) => f.id).sort()).toEqual([...selectorsOf.e4].sort());

      store.close();
    }
  );
});
