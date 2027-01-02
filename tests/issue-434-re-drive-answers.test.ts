import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { MANAGED_WIDGET_SCRIPT, RADIO_CLICK_SCRIPT, driveManagedWidget } from '../src/main/managed-widget';
import { READBACK_SCRIPT, fillWithReadback } from '../src/main/dom-readback';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext } from 'playwright-core';

/**
 * r19 isolation (#434 final gaps): at the submit re-drive the answer-fill
 * pass still failed two Ashby widget classes, and the gate turned any
 * supplied-but-failed answer into a refusal:
 *  1. `_systemfield_location` — the review answer is keyed by the ORPHAN
 *     question handle (the scraped id is the label's for-uuid; no element
 *     carries it), so the managed drive's primary lookup misses.
 *  2. Choice RADIO GROUPS — the label-match click lives in the fill-time
 *     path (fillOne); the re-drive's answer-fill (fillWithReadback) never
 *     takes it.
 *  3. The gate refused on ANY supplied-but-failed answer — optional widget
 *     answers blocked the whole submission.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// ── 1. the managed drive resolves an ORPHAN question handle ────────────────

describe('managed drive: orphan question handles (Ashby location)', () => {
  /** The review answer's key is the label's for-uuid — no element carries it. */
  const ORPHAN_HTML = `
    <html><body>
      <div class="ashby-application-form-field-entry">
        <label for="8187262b-5430-4273-81f0-8f78214e8cd8">Where are you based?</label>
        <div class="_inputContainer_">
          <input role="combobox" class="_input_ ashby-application-form-input-autocomplete"
                 placeholder="Start typing...">
        </div>
      </div>
    </body></html>`;

  it('the marker script resolves the orphan id via label[for] and marks the visible combobox', () => {
    const dom = new JSDOM(ORPHAN_HTML);
    const f = new Function(
      'document',
      'window',
      `return (${MANAGED_WIDGET_SCRIPT.toString()})(${JSON.stringify({
        kind: 'managedMark',
        id: '8187262b-5430-4273-81f0-8f78214e8cd8'
      })});`
    );
    const r = f(dom.window.document, dom.window) as { marked: boolean };
    expect(r.marked).toBe(true);
    const marked = dom.window.document.querySelector('[data-jobly-managed-target="1"]');
    expect(marked).not.toBeNull();
    expect(marked!.getAttribute('role')).toBe('combobox');
  });

  it('driveManagedWidget lands the value through the orphan handle', async () => {
    const typed: string[] = [];
    const page = {
      evaluate: async (_fn: unknown, arg: unknown) => {
        const a = arg as { kind: string };
        if (a.kind === 'managedMark') return { marked: true };
        if (a.kind === 'managedSync') return true;
        if (a.kind === 'managedVerify') return { value: 'Amsterdam' }; // sticky
        return null;
      },
      locator: (sel: string) => ({
        count: async () => 1,
        first: () => ({
          click: async () => {},
          fill: async (v: string) => void typed.push(`fill=${v}`),
          pressSequentially: async (v: string) => void typed.push(`type=${v}`),
          press: async (k: string) => void typed.push(`press=${k}`)
        })
      })
    };
    const ok = await driveManagedWidget(
      page as never,
      '8187262b-5430-4273-81f0-8f78214e8cd8',
      'Amsterdam',
      { selectPollMs: 50 }
    );
    expect(ok).toBe('ok');
    expect(typed).toEqual(['fill=', 'type=Amsterdam', 'press=Enter']);
  });

  it('the readback falls back to the marked widget when the primary handle misses', () => {
    const dom = new JSDOM(
      `<html><body>
        <input name="other" value="x">
        <input data-jobly-managed-target="1" value="Amsterdam">
      </body></html>`
    );
    const f = new Function(
      'document',
      'window',
      'HTMLSelectElement',
      `return (${READBACK_SCRIPT.toString()})(${JSON.stringify({
        kind: 'readback',
        sel: '[name="8187262b-5430-4273-81f0-8f78214e8cd8"]'
      })});`
    );
    const rb = f(
      dom.window.document,
      dom.window,
      dom.window.HTMLSelectElement
    ) as { found: boolean; value?: string };
    expect(rb.found).toBe(true);
    expect(rb.value).toBe('Amsterdam');
  });
});

// ── 2. choice groups take the label-match click route at the re-drive ──────

describe('answer-fill: choice groups route through the label-match click', () => {
  it('fillWithReadback clicks the matching radio and reports ok without the fill ladder', async () => {
    const clicks: Array<{ qid: string; answer: string }> = [];
    const state = { screenshots: [], nativeSets: [], fields: {} };
    const page = {
      evaluate: async (_fn: unknown, arg: unknown) => {
        const a = arg as { kind: string; qid?: string; answer?: string };
        if (a.kind === 'radioClick') {
          clicks.push({ qid: a.qid!, answer: a.answer! });
          return { clicked: true, checked: true };
        }
        return null;
      },
      locator: (s: string) => {
        // Playwright-honest: locator construction is lazy; the radio's FILL
        // throws when attempted (the click route must win before that).
        const isRadio = s.includes('5f9eb52b');
        return {
          count: async () => 1,
          first: () => ({
            click: async () => {
              if (isRadio) throw new Error('cannot type into a radio input');
            },
            fill: async () => {
              if (isRadio) throw new Error('cannot type into a radio input');
            },
            pressSequentially: async () => {
              if (isRadio) throw new Error('cannot type into a radio input');
            },
            press: async () => {
              if (isRadio) throw new Error('cannot type into a radio input');
            }
          })
        };
      }
    };
    const res = await fillWithReadback(
      page as never,
      '3d21d97c-96c0-497d-9607-aa7ba6be37f0_5f9eb52b-3439-4e1a-8bb8-d93ac8db4a88',
      'Full professional fluency',
      state as never
    );
    expect(res.ok).toBe(true);
    expect(clicks).toHaveLength(1);
    expect(state.nativeSets).toEqual([]); // the click route, not the setter rung
  });
});

// ── 2b. Ashby's real radio anatomy: NO <label> — option text is a sibling ───
// Measured live via CDP (r20): Ashby renders choice options as
// <div class=…><input type=radio name="<qid>" value="on"><span>Option text</span></div>
// — closest('label') is null and r.value is "on" for EVERY option, so a
// label-text match can never fire. The matcher must read the option
// container's text.

describe('radio click: Ashby option containers without <label> (r20 live finding)', () => {
  const GROUP = '875a3084-f1d7-4a2c-8975-b7be4fef34bf_4aeb7703-4b54-4040-98c9-2c864e733736';
  const ASHBY_RADIO_HTML = `
    <html><body>
      <div class="choice-row">
        <input type="radio" name="${GROUP}" value="on">
        <span class="option-text">Full professional fluency</span>
      </div>
      <div class="choice-row">
        <input type="radio" name="${GROUP}" value="on">
        <span class="option-text">Native-level fluency</span>
      </div>
    </body></html>`;

  function runScript(dom: JSDOM, answer: string): { clicked: boolean; checked: boolean } {
    const f = new Function(
      'document',
      `return (${RADIO_CLICK_SCRIPT.toString()})(${JSON.stringify({
        kind: 'radioClick',
        qid: GROUP,
        answer
      })});`
    );
    return f(dom.window.document) as { clicked: boolean; checked: boolean };
  }

  it('matches the option container text and registers the click', () => {
    const dom = new JSDOM(ASHBY_RADIO_HTML);
    const r = runScript(dom, 'Full professional fluency');
    expect(r.clicked).toBe(true);
    expect(r.checked).toBe(true);
  });

  it('stays honest when the answer matches no option', () => {
    const dom = new JSDOM(ASHBY_RADIO_HTML);
    const r = runScript(dom, 'Native-level fluency of Mars');
    expect(r.clicked).toBe(false);
  });
});

// ── 3. gate semantics: only genuinely missing REQUIRED answers refuse ──────

/** Ashby-like page: a reliably-filling essay + a widget answer whose fill
 * and ladder both fail (fill throws, native-set blocked, readback empty). */
function formHtml(requiredWidget: boolean): string {
  return `
    <html><body>
      <div id="form" role="tabpanel">
        <div class="ashby-application-form-field-entry">
          <label for="_systemfield_name">Full Name</label>
          <input id="_systemfield_name" name="_systemfield_name" type="text">
        </div>
        <div class="ashby-application-form-field-entry">
          <label for="_systemfield_email">Email</label>
          <input id="_systemfield_email" name="_systemfield_email" type="email">
        </div>
        <div class="ashby-application-form-field-entry">
          <label for="84fbfe2e-1111-4111-8111-111111111111">What makes you a good fit?</label>
          <textarea id="84fbfe2e-1111-4111-8111-111111111111"
                    name="84fbfe2e-1111-4111-8111-111111111111"></textarea>
        </div>
        <div class="ashby-application-form-field-entry">
          <label for="failfield">Where are you based?</label>
          <input id="failfield" name="failfield" type="text"${requiredWidget ? ' required' : ''}>
        </div>
        <button type="submit">Submit Application</button>
      </div>
    </body></html>`;
}

interface PageRecord {
  gotos: string[];
  submitClicks: number;
  blockedNativeSetFor: string | null;
}

function makeAshbyPage(html: string, record: PageRecord) {
  const dom = new JSDOM(html);
  let currentUrl = 'about:blank';
  const runInPage = (fn: unknown, arg: unknown): unknown => {
    const a = arg as { kind?: string; sel?: string; value?: string } | null;
    if (a?.kind === 'nativeSet' && record.blockedNativeSetFor && (a.sel ?? '').includes(record.blockedNativeSetFor)) {
      return false; // the native-setter rung is blocked for this field
    }
    const f =
      typeof fn === 'string'
        ? new Function('document', 'window', `"use strict"; return (${fn});`)
        : new Function(
            'document',
            'window',
            'Event',
            'HTMLInputElement',
            'HTMLTextAreaElement',
            'HTMLSelectElement',
            `"use strict"; const __arg = ${JSON.stringify(arg ?? null)}; return (${fn.toString()})(__arg);`
          );
    return f(
      dom.window.document,
      dom.window,
      dom.window.Event,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement
    );
  };
  const makeLocator = (sel: string) => {
    const el = {
      count: async () => dom.window.document.querySelectorAll(sel).length,
      first: () => el,
      locator: (inner: string) => makeLocator(inner),
      nth: () => el,
      click: async () => {
        if (/type=submit|button/i.test(sel)) record.submitClicks++;
      },
      press: async () => {},
      fill: async (v: string) => {
        if (sel.includes('failfield')) throw new Error('cannot fill a hidden input');
        const target = dom.window.document.querySelector(sel) as HTMLInputElement | null;
        if (target) target.value = v;
      },
      pressSequentially: async (v: string) => {
        if (sel.includes('failfield')) throw new Error('cannot fill a hidden input');
        const target = dom.window.document.querySelector(sel) as HTMLInputElement | null;
        if (target) target.value = v;
      },
      selectOption: async () => {},
      setInputFiles: async () => {},
      getAttribute: async (name: string) =>
        dom.window.document.querySelector(sel)?.getAttribute(name) ?? null,
      allTextContents: async () => [],
      evaluate: async (fn: unknown, arg: unknown) => runInPage(fn, arg),
      evaluateAll: async (fn: unknown, arg: unknown) => runInPage(fn, arg)
    };
    return el;
  };
  const page = {
    goto: async (url: string) => {
      record.gotos.push(url);
      currentUrl = url;
    },
    url: () => currentUrl,
    isClosed: () => false,
    close: async () => {},
    evaluate: async (fn: unknown, arg: unknown) => runInPage(fn, arg),
    frames: () => [],
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    screenshot: async () => Buffer.from('png'),
    locator: (sel: string) => makeLocator(sel)
  };
  return { page, dom };
}

async function makeAgent(html: string, record: PageRecord) {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-gate-'));
  dirs.push(dir);
  const store = await ApplyStore.create(join(dir, 'apply.db'));
  const job = {
    id: 'gate1',
    title: 'Backend Engineer',
    company: 'Joko',
    url: 'https://jobs.ashbyhq.com/joko/gate1/application',
    source: 'ashby'
  };
  store.enqueue(job);
  const freshPages: ReturnType<typeof makeAshbyPage>[] = [];
  const activities: Array<{ operation: string; detail?: string }> = [];
  const context = {
    newPage: async () => {
      const p = makeAshbyPage(html, record);
      freshPages.push(p);
      return p.page;
    },
    close: async () => {}
  } as unknown as BrowserContext;
  const agent = new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: (() => ({ name: 'Ada Lovelace', email: 'ada@example.com' })) as never,
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onActivity: (e) => activities.push({ operation: e.operation, detail: e.detail }),
    launchContext: async () => context
  });
  return { agent, store, freshPages, job, activities };
}

describe('gate semantics: only genuinely missing REQUIRED answers refuse', () => {
  // The full-flow tests (processJob + submit + the evidence probe) run the
  // whole fill/verify chain on jsdom — they need more than the 5s default.
  it('an OPTIONAL supplied answer that fails does not refuse — the row submits and the failure is narrated', { timeout: 20_000 }, async () => {
    const record: PageRecord = { gotos: [], submitClicks: 0, blockedNativeSetFor: 'failfield' };
    const { agent, store, freshPages, job, activities } = await makeAgent(formHtml(false), record);
    await agent.processJob(job.id);
    expect(store.getByJobId(job.id)!.state).toBe('awaiting-review');

    // §3 (PR-1): the submission goes out but the fixture yields no captured
    // confirmation → honest UNKNOWN, never 'applied'. doSubmit reports it by
    // rejecting with "outcome unknown"; the row lands in unknown-submit.
    await expect(agent.submit(job.id, { failfield: 'Amsterdam' })).rejects.toThrow(/outcome unknown|unknown/i);

    // The submission went out — an optional answer's infrastructure failure
    // must not block it, and the skip is narrated to the job log.
    expect(store.getByJobId(job.id)!.state).toBe('unknown-submit');
    expect(
      activities.some(
        (a) => a.operation === 'reviewAnswerFill' && (a.detail ?? '').includes('failfield')
      )
    ).toBe(true);
    console.log('[diagnostic] freshPages:', freshPages.length, 'submitClicks:', record.submitClicks);
  });

  it('a REQUIRED supplied answer that fails refuses (needs-human)', { timeout: 20_000 }, async () => {
    const record: PageRecord = { gotos: [], submitClicks: 0, blockedNativeSetFor: 'failfield' };
    const { agent, store, job } = await makeAgent(formHtml(true), record);
    await agent.processJob(job.id);
    expect(store.getByJobId(job.id)!.state).toBe('awaiting-review');

    await expect(agent.submit(job.id, { failfield: 'Amsterdam' })).rejects.toThrow(
      /needs-human/
    );
    expect(store.getByJobId(job.id)!.state).toBe('failed');
  });

  it('a REQUIRED answer that was never supplied refuses (genuinely missing)', { timeout: 20_000 }, async () => {
    const record: PageRecord = { gotos: [], submitClicks: 0, blockedNativeSetFor: 'failfield' };
    const { agent, store, job } = await makeAgent(formHtml(true), record);
    await agent.processJob(job.id);
    expect(store.getByJobId(job.id)!.state).toBe('awaiting-review');

    await expect(agent.submit(job.id, {})).rejects.toThrow(/needs-human/);
    expect(store.getByJobId(job.id)!.state).toBe('failed');
  });

  it('the resume ATTACHMENT covers the required resume field (r20 live blocker)', { timeout: 20_000 }, async () => {
    // Ashby marks the resume upload required. The plan excludes file fields
    // from `fields` by design (they attach natively) — the gate must count
    // the attachment as covering that requirement, not report it missing.
    // LIVE MEASURED (r20c): Ashby's resume field scrapes with a TEXT-ish
    // type, not 'file' — so the coverage must match the field by ID, not by
    // the file type.
    const html = `
      <html><body>
        <div id="form" role="tabpanel">
          <div class="ashby-application-form-field-entry">
            <label for="_systemfield_name">Full Name</label>
            <input id="_systemfield_name" name="_systemfield_name" type="text">
          </div>
          <div class="ashby-application-form-field-entry">
            <label for="_systemfield_resume">Resume</label>
            <input id="_systemfield_resume" name="_systemfield_resume" type="text" required>
          </div>
          <button type="submit">Submit Application</button>
        </div>
      </body></html>`;
    const record: PageRecord = { gotos: [], submitClicks: 0, blockedNativeSetFor: '' };
    const dir = mkdtempSync(join(tmpdir(), 'jobly-resume-gate-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    const job = {
      id: 'gate-resume',
      title: 'Backend Engineer',
      company: 'Joko',
      url: 'https://jobs.ashbyhq.com/joko/gate-resume/application',
      source: 'ashby'
    };
    store.enqueue(job);
    const activities: Array<{ operation: string; detail?: string }> = [];
    const context = {
      newPage: async () => {
        const p = makeAshbyPage(html, record);
        return p.page;
      },
      close: async () => {}
    } as unknown as BrowserContext;
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      // The profile HAS a resume — the plan records resumePath + the field's
      // scraped id.
      getProfile: (() => ({
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        resumePath: 'C:\\fake\\resume.pdf'
      })) as never,
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      onActivity: (e) => activities.push({ operation: e.operation, detail: e.detail }),
      launchContext: async () => context
    });
    await agent.processJob(job.id);
    expect(store.getByJobId(job.id)!.state).toBe('awaiting-review');

    // The gate must NOT refuse on _systemfield_resume — the attachment covers it.
    // Issue #558 §3 (PR-1): the submit goes out unconfirmed on this fixture →
    // honest UNKNOWN, never 'applied'. doSubmit rejects with "outcome unknown".
    await expect(agent.submit(job.id, {})).rejects.toThrow(/outcome unknown|unknown/i);
    expect(store.getByJobId(job.id)!.state).toBe('unknown-submit');
    store.close();
  });
});
