import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { collectFields } from '../src/main/form-collect';
import { nextApplyHopAction } from '../src/main/apply-hop';
import { waitForFormReady, userFacingFormFailure } from '../src/main/form-readiness';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';

/**
 * Issue #431 — the apply agent must never fill a job board's newsletter/
 * search/login form instead of following the Apply CTA to the real ATS.
 *
 * Live repro (r16): arbeitnow Joko listing → the page embeds a "LATEST JOBS —
 * Receive an email every week" newsletter <form> (one email input). The
 * APPLY-HOP loop probed the page, saw 1 scrapable field and broke out — the
 * Apply Now control was never clicked and the agent filled the newsletter
 * box with the user's email. Only the review gate stopped a wrong outward-
 * facing action.
 *
 * Fix contract:
 *  1. collectFields classifies obvious non-application forms (newsletter/
 *     subscribe/search/login) and never returns them as the application form;
 *     when a page has several <form>s the application form wins.
 *  2. The hop decision follows a plausible Apply control FIRST — a form is
 *     accepted only when no Apply-type control exists (or the same control
 *     was already clicked and the page did not advance).
 *  3. A rejected non-application page fails FAST (no polling to the deadline)
 *     with user-facing copy that names what was found instead.
 *  4. The review payload names the form target (page URL + title) so a
 *     wrong-form fill is obvious to the operator.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-431-test-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const LISTING_HTML = `
<html><body>
  <main>
    <h1>Software Engineer, Full-Stack</h1>
    <a id="apply-btn" href="/jobs/137454/apply">Apply Now</a>
    <form class="newsletter-signup" action="/subscribe">
      <h3>LATEST JOBS — Receive an email every week</h3>
      <input type="email" name="email" placeholder="Your email address" required>
      <button type="submit">Subscribe</button>
    </form>
  </main>
</body></html>`;

const APPLICATION_FORM_HTML = `
<html><body>
  <form id="application-form" action="/applications" method="post">
    <label for="first_name">First Name</label><input id="first_name" name="first_name" type="text">
    <label for="last_name">Last Name</label><input id="last_name" name="last_name" type="text">
    <label for="email">Email Address</label><input id="email" name="email" type="email">
    <label for="resume">Resume</label><input id="resume" name="resume" type="file">
    <button type="submit">Submit Application</button>
  </form>
</body></html>`;

describe('#431 collectFields: non-application forms never count as the application form', () => {
  it('rejects a newsletter subscribe form (ok:false + non-application error)', () => {
    const dom = new JSDOM(LISTING_HTML);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(false);
    expect((r as { error?: string }).error ?? '').toMatch(/non-application/i);
    expect(r.fields).toEqual([]);
  });

  it('rejects a login form (sign_in action)', () => {
    const dom = new JSDOM(`
      <html><body>
        <form action="/users/sign_in" id="new_user">
          <input type="email" name="user[email]">
          <input type="password" name="user[password]">
          <button type="submit">Log in</button>
        </form>
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(false);
    expect((r as { error?: string }).error ?? '').toMatch(/non-application/i);
  });

  it('when a newsletter form AND an application form exist, the application form wins', () => {
    const dom = new JSDOM(`
      <html><body>
        ${LISTING_HTML}
        ${APPLICATION_FORM_HTML}
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    const ids = r.fields.map((f) => f.id);
    expect(ids).toContain('first_name');
    expect(ids).toContain('last_name');
    expect(ids).not.toContain('emailnewsletter');
    expect(r.fields).toHaveLength(4);
  });

  it('a header search box is skipped in favor of the application form', () => {
    const dom = new JSDOM(`
      <html><body>
        <form role="search" class="search-bar" action="/jobs/search">
          <input type="text" name="q" placeholder="Search jobs">
          <button type="submit">Search</button>
        </form>
        ${APPLICATION_FORM_HTML}
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    expect(r.fields.map((f) => f.id)).toContain('first_name');
  });

  it('regression: a real application form is never rejected', () => {
    const dom = new JSDOM(APPLICATION_FORM_HTML);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    expect(r.fields).toHaveLength(4);
    expect((r as { error?: string }).error).toBeUndefined();
  });

  it('regression #109: formless Workday-style bare inputs still collect document-wide', () => {
    const dom = new JSDOM(`
      <html><body>
        <div class="apply-wizard">
          <label for="first_name">First Name</label><input id="first_name" name="first_name" type="text" data-automation-id="firstName">
          <label for="email">Email</label><input id="email" name="email" type="email" data-automation-id="email">
          <button type="submit">Next</button>
        </div>
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    expect(r.fields).toHaveLength(2);
  });

  it('regression: consent widgets still skipped (issue #109)', () => {
    const dom = new JSDOM(`
      <html><body>
        ${APPLICATION_FORM_HTML}
        <input id="onetrust-accept-btn-container" name="onetrust" type="text">
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.fields.map((f) => f.id)).not.toContain('onetrust-accept-btn-container');
  });
});

describe('#431 apply-hop decision: follow the Apply CTA before accepting any form', () => {
  it('newsletter listing page: rejected form + fresh Apply candidate → click the CTA', () => {
    expect(
      nextApplyHopAction({ form: { ok: false }, candidate: { key: 'apply-now' }, seenKeys: new Set() })
    ).toEqual({ action: 'click', key: 'apply-now' });
  });

  it('a scrapable form never beats a fresh Apply control (formless newsletter case)', () => {
    expect(
      nextApplyHopAction({ form: { ok: true }, candidate: { key: 'apply-now' }, seenKeys: new Set() })
    ).toEqual({ action: 'click', key: 'apply-now' });
  });

  it('the real application page (no Apply control, form present) → accept', () => {
    expect(
      nextApplyHopAction({ form: { ok: true }, candidate: null, seenKeys: new Set() })
    ).toEqual({ action: 'accept' });
  });

  it('no Apply control and no form → stop', () => {
    expect(
      nextApplyHopAction({ form: { ok: false }, candidate: null, seenKeys: new Set() })
    ).toEqual({ action: 'stop' });
  });

  it('the same Apply control clicked twice (page did not advance) → accept the present form', () => {
    expect(
      nextApplyHopAction({
        form: { ok: true },
        candidate: { key: 'apply-now' },
        seenKeys: new Set(['apply-now'])
      })
    ).toEqual({ action: 'accept' });
  });

  it('the same Apply control clicked twice and still no form → stop hopping', () => {
    expect(
      nextApplyHopAction({
        form: { ok: false },
        candidate: { key: 'apply-now' },
        seenKeys: new Set(['apply-now'])
      })
    ).toEqual({ action: 'stop' });
  });
});

const NON_APP_ERROR = 'non-application form on page (newsletter/subscribe/search/login widget)';

describe('#431 waitForFormReady: a rejected non-application page fails fast', () => {
  it('returns the reject reason immediately — no polling to the deadline', async () => {
    const sleeps: number[] = [];
    const r = await waitForFormReady({ evaluate: async () => null } as never, {
      timeoutMs: 5_000,
      probe: async () => ({ form: false, fields: 0, reject: { reason: NON_APP_ERROR } }),
      sleep: async (ms) => {
        sleeps.push(ms);
      }
    });
    expect(r).toEqual({ ok: false, error: NON_APP_ERROR });
    expect(sleeps).toEqual([]);
  });

  it('regression #104: a plain not-ready page still polls until the deadline', async () => {
    const r = await waitForFormReady({ evaluate: async () => null } as never, {
      timeoutMs: 400,
      probe: async () => ({ form: false, fields: 0 }),
      sleep: async () => {}
    });
    expect(r).toEqual({ ok: false, error: 'no form found on page' });
  });
});

describe('#431 user-facing failure copy names the non-application form', () => {
  it('the non-application verdict gets specific copy, not the generic one', () => {
    const copy = userFacingFormFailure(NON_APP_ERROR);
    expect(copy).toMatch(/newsletter|not an application|no application form/i);
    expect(copy).not.toMatch(/didn't load a form/);
  });

  it('regression #104: an unrendered form keeps the generic copy', () => {
    expect(userFacingFormFailure('no form found on page')).toMatch(/didn't load a form/);
  });
});

// ── Review payload names the form target (page URL + title) ─────────────────

const JOB = {
  id: 'j1',
  title: 'Software Engineer, Full-Stack',
  company: 'Joko',
  url: 'https://www.arbeitnow.fr/jobs/companies/joko/software-engineer-full-stack-paris-137454',
  source: 'arbeitnow'
};

const LISTING_URL = 'https://www.arbeitnow.fr/jobs/companies/joko/software-engineer-full-stack-paris-137454';
const LISTING_TITLE = 'Joko — Software Engineer, Full-Stack | Arbeitnow';

/** Fake page: the newsletter form is what a scrape sees; Apply is NOT
 * followed here (no candidate) so the run reaches the review gate on the
 * wrong form — the payload must make that visible. */
function makeFakePage() {
  const filled: { id: string; value: string }[] = [];
  const page: Record<string, unknown> = {
    goto: async () => {},
    url: () => LISTING_URL,
    isClosed: () => false,
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    frames: () => [],
    screenshot: async () => Buffer.from('png'),
    locator: ((_selector: string) => {
      const el = {
        count: async () => 1,
        first: () => el,
        fill: async (v: string) => {
          filled.push({ id: _selector, value: v });
        },
        click: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {},
        allTextContents: async () => []
      };
      return el;
    }),
    evaluate: (async (fn: unknown) => {
      if (typeof fn === 'string') {
        // collectFields source — the newsletter form's single email field.
        return {
          ok: true,
          fields: [{ id: 'email', label: '', nameAttr: 'email', type: 'email', required: false }],
          submitText: 'Subscribe'
        };
      }
      const src = String(fn);
      if (src.includes('document.title')) return LISTING_TITLE;
      return null; // consent wall / apply-candidate probes: nothing there
    }) as never
  };
  return { page: page as never, filled };
}

describe('#431 review payload names the form target', () => {
  it('the review gate payload carries the page URL + title the form came from', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const { page } = makeFakePage();
    let payload: { formTarget?: { url: string; title: string } } | null = null;
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: () => ({
        title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
      }),
      learnedLookup: () => null,
      onReview: (p: unknown) => {
        payload = p as { formTarget?: { url: string; title: string } };
      },
      onStateChange: () => {},
      onActivity: () => {},
      llmCall: async () => '{"mappings":{}}',
      launchContext: async () => ({ newPage: async () => page, close: async () => {} } as never)
    } as never);
    await agent.processJob(JOB.id);
    expect(payload).not.toBeNull();
    expect(payload!.formTarget).toEqual({ url: LISTING_URL, title: LISTING_TITLE });
    store.close();
  });
});
