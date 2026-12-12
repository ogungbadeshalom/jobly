import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { scrapeFields } from '../src/main/apply-agent';

/**
 * Issue #109 reproduction — the two root causes behind "apply flow never
 * reaches the form" on all 4 pool ATS platforms:
 *
 * 1. Formless-DOM scraping: Workday's real apply form has ZERO <form>
 *    elements (bare React inputs). scrapeFields hard-requires a <form>
 *    (apply-agent.ts:258), so even with navigation fixed, Workday fails.
 * 2. Missing Apply-button navigation: every pool posting URL is a job
 *    LANDING page — the agent must click "Apply" (1–2 hops) before a form
 *    exists anywhere on the page. Nothing in the current code searches for
 *    apply-entry points.
 *
 * These tests are RED on the current code for exactly those reasons.
 */

/** Build a fake Playwright Page whose evaluate() runs the given in-page
 * closure against a jsdom document (Playwright would run it in the page). */
function jsdomPage(html: string) {
  const dom = new JSDOM(html, { url: 'https://example.com/job/1' });
  const doc = dom.window.document;
  return {
    dom,
    evaluate: async (fn: () => unknown) => {
      const g = globalThis as { document?: unknown };
      const prev = g.document;
      g.document = doc;
      try {
        return fn();
      } finally {
        if (prev === undefined) delete g.document;
        else g.document = prev;
      }
    }
  };
}

describe('issue #109 — reproduction (red)', () => {
  it('ROOT CAUSE 2: scrapeFields fails on a formless React-style apply page', async () => {
    // Workday-style: 20 bare inputs, not a single <form> tag.
    const page = jsdomPage(`
      <div class="wd-wrapper">
        <label>First name <input data-automation-id="legalNameSection_firstName" name="firstName"></label>
        <label>Last name <input data-automation-id="legalNameSection_lastName" name="lastName"></label>
        <label>Email <input data-automation-id="email" name="email" type="email"></label>
        <textarea data-automation-id="resumeCoverLetter"></textarea>
        <select name="country"><option>United States</option></select>
        <button data-automation-id="applyButton">Apply</button>
      </div>`);
    const result = await scrapeFields(page as never);
    expect(result.ok).toBe(true); // FAILS today: returns ok:false 'no form found on page'
    if (result.ok) expect(result.fields.length).toBeGreaterThanOrEqual(5);
  });

  it('ROOT CAUSE 1: findApplyCandidates discovers apply-entry points on a landing page', async () => {
    // Landing page fixture: no form anywhere, only an "Apply" entry point.
    const dom = new JSDOM(
      `<html><body>
         <h1>Senior Engineer</h1>
         <a href="/job/1/apply" class="apply-link">Apply</a>
         <button data-automation-id="ADP-apply">Apply to this job</button>
       </body></html>`,
      { url: 'https://example.com/job/1' }
    );
    // The helper does not exist yet — the navigation hop was never built.
    const { findApplyCandidates } = (await import('../src/main/apply-agent')) as {
      findApplyCandidates: unknown;
    };
    expect(typeof findApplyCandidates).toBe('function');
    const candidates = (
      findApplyCandidates as (doc: Document) => Array<{ text: string; href?: string }>
    )(dom.window.document);
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    expect(candidates[0]).toMatchObject({ text: expect.stringMatching(/apply/i) });
  });
});
