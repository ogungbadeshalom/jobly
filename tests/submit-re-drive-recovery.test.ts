import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext } from 'playwright-core';

/**
 * r18 re-drive recovery (#434 decisive evidence): after review-gate approval,
 * agent.submit's re-drive landed on a different page/context than the live
 * form — the URL guard passed while every fill returned "field not found"
 * ("fill failed; fill failed" with correct field-id keys), and a CDP attach
 * proved the live page's form was filled and drivable. The user had ALREADY
 * approved; failing the row was the worst outcome.
 *
 * The contract under test:
 *  1. The re-drive detects a stale handle (closed, or off the recorded URL)
 *     and RECOVERS instead of failing: re-open the recorded URL, wait for
 *     form readiness, replay the recorded fill plan (mapped fields), then the
 *     review answers, then the submit click.
 *  2. Ashby renders its application form WITHOUT a <form> element — the
 *     submit click must not die at "no form" on a formless page.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'rd1',
  title: 'Backend Engineer',
  company: 'Joko',
  url: 'https://jobs.ashbyhq.com/joko/rd1/application',
  source: 'ashby'
};

/** Ashby-like application page: NO <form> element, UUID-named essay textarea,
 * enough controls to pass the formless readiness bar (>=3). */
const FORM_HTML = `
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
      <button type="submit" class="ashby-application-form-submit">Submit Application</button>
    </div>
  </body></html>`;

const ESSAY_ID = '84fbfe2e-1111-4111-8111-111111111111';

/** A jsdom-backed DriverPage double: real DOM, real in-page script execution
 * (function sources AND serialized strings), records navigations and clicks. */
function makeAshbyPage(html: string) {
  const dom = new JSDOM(html);
  const record = { gotos: [] as string[], submitClicks: 0 };
  let currentUrl = 'about:blank';
  const runInPage = (fn: unknown, arg: unknown): unknown => {
    // String scripts (collectFields et al.) are complete call expressions —
    // evaluate them as-is. Function sources get the arg injected, exactly the
    // way page.evaluate passes it, with the DOM globals they reference.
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
        const target = dom.window.document.querySelector(sel) as HTMLInputElement | null;
        if (target) target.value = v;
      },
      pressSequentially: async (v: string) => {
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

async function makeAgent(html: string) {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-re-drive-'));
  dirs.push(dir);
  const store = await ApplyStore.create(join(dir, 'apply.db'));
  store.enqueue(JOB);
  const freshPages: ReturnType<typeof makeAshbyPage>[] = [];
  const context = {
    newPage: async () => {
      const p = makeAshbyPage(html);
      freshPages.push(p);
      return p.page;
    },
    close: async () => {}
  } as unknown as BrowserContext;
  const agent = new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: (() => ({
      name: 'Ada Lovelace',
      email: 'ada@example.com'
    })) as never,
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    launchContext: async () => context
  });
  return { agent, store, freshPages };
}

describe('r18 re-drive recovery (#434)', () => {
  // These are full agent runs (navigate → readiness → scrape → fills →
  // review park → submit → evidence) — legitimately ~2.5-3s each, and under
  // CI's parallel load they repeatedly tipped over the 5s global default
  // (r6/r31: the same file flaked at this boundary on branches that do not
  // touch it). A realistic timeout, not a slower assertion.
  it('a stale review page re-drives: re-open the recorded URL, wait readiness, replay the recorded fill plan + review answers, submit', { timeout: 20_000 }, async () => {
    const { agent, store, freshPages } = await makeAgent(FORM_HTML);
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');

    // Simulate the pause outliving the page handle: the agent's page is gone.
    (agent as unknown as { page: unknown }).page = {
      isClosed: () => true,
      url: () => JOB.url
    };

    // The user approves with the essay answer.
    // Issue #558 §3 (PR-1): the re-drive submit goes out but this fixture
    // yields no captured confirmation → honest UNKNOWN, never 'applied'
    // (never died at "agent page closed"). doSubmit reports it by rejecting.
    await expect(agent.submit(JOB.id, { [ESSAY_ID]: 'I build reliable pipelines.' })).rejects.toThrow(/outcome unknown|unknown/i);
    expect(store.getByJobId(JOB.id)!.state).toBe('unknown-submit');
    // The recovery re-opened the recorded URL on a FRESH page...
    const recovery = freshPages[freshPages.length - 1];
    expect(recovery.record.gotos).toContain(JOB.url);
    // ...replayed the recorded fill plan (the mapped email)...
    expect(
      (
        recovery.dom.window.document.querySelector(
          'input[name="_systemfield_email"]'
        ) as HTMLInputElement
      ).value
    ).toBe('ada@example.com');
    // ...filled the review answer into the essay...
    expect(
      (
        recovery.dom.window.document.querySelector(
          `textarea[name="${ESSAY_ID}"]`
        ) as HTMLTextAreaElement
      ).value
    ).toBe('I build reliable pipelines.');
    // ...and clicked the formless page's submit control.
    expect(recovery.record.submitClicks).toBe(1);
  });

  it('clickSubmit does not die at "no form" on a formless (Ashby-style) page', { timeout: 20_000 }, async () => {
    const { clickSubmit } = await import('../src/main/driver');
    const { page, record } = makeAshbyPage(FORM_HTML);
    const res = await clickSubmit(page as never);
    expect(res.ok).toBe(true);
    expect(record.submitClicks).toBe(1);
  });

  it('a live page already on the recorded URL skips recovery (guard regression)', { timeout: 20_000 }, async () => {
    const { agent, store, freshPages } = await makeAgent(FORM_HTML);
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    const pagesBefore = freshPages.length;

    // The paused page is alive and still on the recorded URL — the normal
    // path. The re-drive must reuse it, not rebuild. Issue #558 §3 (PR-1):
    // the submit goes out unconfirmed on this fixture → honest UNKNOWN.
    await expect(agent.submit(JOB.id, { [ESSAY_ID]: 'Typed on the live page.' })).rejects.toThrow(/outcome unknown|unknown/i);
    expect(store.getByJobId(JOB.id)!.state).toBe('unknown-submit');
    expect(freshPages.length).toBe(pagesBefore); // no extra page opened
    // The essay landed on the ORIGINAL paused page.
    const pausedPage = freshPages[0];
    expect(
      (
        pausedPage.dom.window.document.querySelector(
          `textarea[name="${ESSAY_ID}"]`
        ) as HTMLTextAreaElement
      ).value
    ).toBe('Typed on the live page.');
  });
});
