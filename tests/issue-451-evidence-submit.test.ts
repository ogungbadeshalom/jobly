import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext } from 'playwright-core';

/**
 * Issue #451 (r20, CRITICAL): the ledger recorded "Submitted ✓" when the real
 * Ashby form never posted — the product inferred submission from the click
 * path completing. A click completing the path is NOT evidence of acceptance.
 *
 * The contract: before recording `submitted`, the post-submit page must show
 * EVIDENCE — navigation to a different URL, DOM success markers, or the
 * form's absence with no validation errors. Anything unverifiable records
 * UNKNOWN_SUBMIT (needs verification — the #306 two-phase honesty), and a
 * client-side rejection (validation errors, form still filled) records
 * failed. The r20d companion: a REQUIRED field empty on the live form is a
 * pre-click refusal.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'ev1',
  title: 'Backend Engineer',
  company: 'Joko',
  url: 'https://jobs.ashbyhq.com/joko/ev1/application',
  source: 'ashby'
};

/** Ashby-like formless page with a submit button. */
function formHtml(): string {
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
        <button type="submit" class="ashby-application-form-submit">Submit Application</button>
      </div>
    </body></html>`;
}

type PostClick = 'none' | 'navigate' | 'validation' | 'form-gone';

interface PageOpts {
  postClick?: PostClick;
  /** r20d: a field whose value never lands — locator.fill no-ops for it. */
  nonStickyField?: string | null;
  /** The readback LIES for this field (reports the intent as landed). */
  lieReadbackFor?: string | null;
}

function makeAshbyPage(html: string, postClick: PostClick, opts: PageOpts = {}) {
  const dom = new JSDOM(html);
  const record = { gotos: [] as string[], submitClicks: 0 };
  let currentUrl = 'about:blank';
  const runInPage = (fn: unknown, arg: unknown): unknown => {
    const a = arg as { kind?: string; sel?: string } | null;
    if (
      a?.kind === 'readback' &&
      opts.lieReadbackFor &&
      (a.sel ?? '').includes(opts.lieReadbackFor)
    ) {
      // The ladder reports the value as landed — the live DOM disagrees.
      return {
        found: true,
        value: 'Amsterdam',
        selectedLabel: null,
        ariaInvalid: false,
        valid: true,
        alertText: null,
        identity: 'input',
        occludedBy: null
      };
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
    const result = f(
      dom.window.document,
      dom.window,
      dom.window.Event,
      dom.window.HTMLInputElement,
      dom.window.HTMLTextAreaElement,
      dom.window.HTMLSelectElement
    );
    // In-page scripts read window.location.href, which the jsdom document
    // never updates — attribute url results to the page's tracked url (the
    // same attribution the browser-use sidecar protocol carries).
    if (
      result &&
      typeof result === 'object' &&
      'url' in (result as Record<string, unknown>) &&
      typeof (result as { url: unknown }).url === 'string'
    ) {
      (result as { url: string }).url = currentUrl;
    }
    return result;
  };
  const makeLocator = (sel: string) => {
    const nonSticky = !!opts.nonStickyField && sel.includes(opts.nonStickyField);
    const el = {
      count: async () => dom.window.document.querySelectorAll(sel).length,
      first: () => el,
      locator: (inner: string) => makeLocator(inner),
      nth: () => el,
      click: async () => {
        if (/type=submit|button/i.test(sel)) {
          record.submitClicks++;
          if (postClick === 'navigate') {
            currentUrl = currentUrl.replace(/\/application$/, '/application/confirmation');
          }
          if (postClick === 'validation') {
            const alert = dom.window.document.createElement('div');
            alert.setAttribute('role', 'alert');
            alert.textContent = 'Location is required';
            dom.window.document.body.appendChild(alert);
          }
          if (postClick === 'form-gone') {
            dom.window.document.querySelector('#form')?.remove();
          }
        }
      },
      press: async () => {},
      fill: async (v: string) => {
        if (nonSticky) return; // the value never lands (r20d)
        const target = dom.window.document.querySelector(sel) as HTMLInputElement | null;
        if (target) target.value = v;
      },
      pressSequentially: async (v: string) => {
        if (nonSticky) return; // the value never lands (r20d)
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
  return { page, record, dom };
}

async function makeAgent(html: string, postClick: PostClick, opts: PageOpts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-ev-'));
  dirs.push(dir);
  const store = await ApplyStore.create(join(dir, 'apply.db'));
  store.enqueue(JOB);
  const context = {
    newPage: async () => makeAshbyPage(html, postClick, opts).page,
    close: async () => {}
  } as unknown as BrowserContext;
  const agent = new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: (() => ({ name: 'Ada Lovelace', email: 'ada@example.com' })) as never,
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    launchContext: async () => context
  });
  return { agent, store };
}

describe('issue #451 — evidence-based submitted state', () => {
  it('a click with NO post-submit evidence records UNKNOWN_SUBMIT — never submitted', async () => {
    const { agent, store } = await makeAgent(formHtml(), 'none');
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');

    // The click completes the path; the page keeps the same URL, the form is
    // still there with values, no success markers, no validation errors —
    // the r20 shape (Ashby never posted). The ledger must NOT say submitted:
    // the row goes UNKNOWN (needs verification) and doSubmit reports it.
    await expect(agent.submit(JOB.id, {})).rejects.toThrow(/outcome unknown/);

    expect(store.getByJobId(JOB.id)!.state).toBe('unknown-submit');
  });

  it('navigation to a confirmation URL is evidence — records submitted', async () => {
    const { agent, store } = await makeAgent(formHtml(), 'navigate');
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');

    await agent.submit(JOB.id, {});

    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
  });

  it('client-side validation rejection is failed — the click never posted', async () => {
    const { agent, store } = await makeAgent(formHtml(), 'validation');
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');

    await agent.submit(JOB.id, {});

    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    expect(store.getByJobId(JOB.id)!.error).toContain('Location is required');
  });

  it('the form gone with no validation errors is evidence — records submitted', async () => {
    const { agent, store } = await makeAgent(formHtml(), 'form-gone');
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');

    await agent.submit(JOB.id, {});

    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
  });

  // ── #451 fix 2 (r20d): a REQUIRED field empty on the LIVE form is a hard
  // refusal — even when the fill ladder REPORTED success (the r20 shape: the
  // managed-widget drive reported ok while the value never stuck on the real
  // combobox, leaving the required location empty).
  it('a REQUIRED field empty on the live form refuses before the click — even when the ladder reported success', async () => {
    const html = `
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
            <label for="ghostfield">Where are you based?</label>
            <input id="ghostfield" name="ghostfield" type="text" required>
          </div>
          <button type="submit">Submit Application</button>
        </div>
      </body></html>`;
    const { agent, store } = await makeAgent(html, 'none', {
      nonStickyField: 'ghostfield',
      lieReadbackFor: 'ghostfield'
    });
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');

    // The user supplied the answer; the ladder reported it landed (the
    // readback lied). The LIVE DOM says the required field is empty — the
    // evidence-based gate must refuse BEFORE the click.
    await agent.submit(JOB.id, { ghostfield: 'Amsterdam' });

    expect(store.getByJobId(JOB.id)!.state).toBe('failed');
    expect(store.getByJobId(JOB.id)!.error).toContain('ghostfield');
    expect(store.getByJobId(JOB.id)!.error).toContain('empty on the live form');
  }, 15000); // 3× headroom over vitest's 5s default: this drives the full agent + fake-page flow, and the windows-latest runner breaches 5s under load — 4 identical timeouts on 2026-12-26 (main: #470 run 51988214115, #471 run 51988252654; PR #478: run 52020332634 attempts 1+2)
});
