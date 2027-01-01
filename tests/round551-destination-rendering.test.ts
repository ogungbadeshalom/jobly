import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { collectFields } from '../src/main/form-collect';
import { extendDeadlineAfterContinue } from '../src/main/apply-hop';
import { userFacingFormFailure } from '../src/main/form-readiness';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';

/**
 * Issue #551 slice 1 — destination forms must render after the Apply-hop.
 *
 * Fixes are derived from LIVE CDP anatomies (qa-evidence/jl551/, r551):
 *  - WORKDAY (salesforce wd12): Apply → "Start Your Application" modal (the
 *    applyManually anchor mounts seconds after the click) → /apply/applyManually
 *    → ~12s spinner → the guest wizard renders. r47 starved: the 60s OPENING
 *    deadline was spent before the wizard's own mount, so the row died with
 *    "This application page didn't load a form". Contract: the guest/continue
 *    candidate is FOUND by polling (the modal mounts late), and a successful
 *    continue click extends the form-wait deadline by a mount budget.
 *  - ARBEITNOW (hiltermann): the Apply click opens the destination ATS
 *    (recruitee) in a POPUP TAB; the main page never advances. r47 hopped
 *    twice on the same listing and never followed the popup. Contract: after
 *    a hop click the agent adopts a newly opened page as the working page.
 *  - ASHBY (dead posting shape): no Apply candidate and no form — the row
 *    must FAIL with copy naming that (not the generic "didn't load a form").
 *  - SMARTRECRUITERS (redbull custom domain): the posting URL redirects to a
 *    marketing home with NO <form> — the formless scrape path has no widget
 *    scrutiny, so 3 location/search UI controls passed readiness and the run
 *    ended "could not fill any fields". Contract: the formless path rejects
 *    all-widget control sets exactly like the <form> path already does.
 */

describe('#551 workday: a successful guest/continue click extends the form-wait deadline', () => {
  it('an expired opening deadline is extended by the wizard mount budget', () => {
    const now = 1_000_000;
    const expired = now - 5; // deadline already passed
    expect(extendDeadlineAfterContinue(expired, now)).toBe(now + 45_000);
  });

  it('a deadline still in the future is never shortened', () => {
    const now = 1_000_000;
    const far = now + 120_000;
    expect(extendDeadlineAfterContinue(far, now)).toBe(far);
  });

  it('an imminent deadline becomes at least now + mount budget', () => {
    const now = 1_000_000;
    const soon = now + 1_000;
    expect(extendDeadlineAfterContinue(soon, now)).toBe(now + 45_000);
  });
});

describe('#551 ashby: the no-candidate no-form failure names what was (not) found', () => {
  it('generic no-form copy gains the closed/removed naming when NO Apply candidate was ever seen', () => {
    const copy = userFacingFormFailure('no form found on page', { sawApplyCandidate: false });
    expect(copy).toMatch(/no Apply control|apply control/i);
    expect(copy).toMatch(/closed|removed|unavailable/i);
    expect(copy).not.toBe("This application page didn't load a form — try again or skip.");
  });

  it('the generic copy is kept when a candidate WAS seen (the hop fired, form still missing)', () => {
    expect(userFacingFormFailure('no form found on page', { sawApplyCandidate: true })).toBe(
      "This application page didn't load a form — try again or skip."
    );
  });

  it('non-application rejections keep their specific copy regardless', () => {
    const err = 'non-application form on page (newsletter/subscribe/search/login widget)';
    expect(userFacingFormFailure(err, { sawApplyCandidate: false })).toMatch(
      /newsletter|not an application|no application form/i
    );
  });

  it('the legacy single-argument call is unchanged', () => {
    expect(userFacingFormFailure('no form found on page')).toBe(
      "This application page didn't load a form — try again or skip."
    );
  });
});

describe('#551 smartrecruiters: the formless scrape path rejects all-widget control sets', () => {
  it('a formless marketing home (location select + search inputs) is a non-application page', () => {
    const dom = new JSDOM(`
      <html><body>
        <div class="location-picker">
          <select aria-label="Select your location"><option>United States</option></select>
        </div>
        <input type="text" placeholder="Search jobs" aria-label="Search jobs">
        <input type="text" placeholder="Keyword" aria-label="Keyword">
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(false);
    expect((r as { error?: string }).error ?? '').toMatch(/non-application/i);
    expect(r.fields).toEqual([]);
  });

  it('a formless real application page (name/email/phone) still collects', () => {
    const dom = new JSDOM(`
      <html><body>
        <input id="_systemfield_name" name="_systemfield_name" type="text" placeholder="Full name">
        <input id="_systemfield_email" name="_systemfield_email" type="email" placeholder="Email">
        <input id="phone" name="phone" type="tel" placeholder="Phone">
        <textarea id="cover" name="cover" placeholder="Cover letter"></textarea>
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    expect(r.fields.length).toBeGreaterThanOrEqual(3);
  });

  it('a formless page mixing real fields with a location widget is NOT rejected', () => {
    const dom = new JSDOM(`
      <html><body>
        <input id="first_name" name="first_name" type="text">
        <input id="last_name" name="last_name" type="text">
        <input id="email" name="email" type="email">
        <select aria-label="Location"><option>Amsterdam</option></select>
      </body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    expect(r.fields.length).toBe(4);
  });
});

// ── Agent-level: popup adoption (arbeitnow) + workday continue chain ────────

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-551-test-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const LISTING_URL = 'https://www.arbeitnow.nl/jobs/companies/hiltermann-lease-bv/qa-engineer-hoofddorp-424050';
const POPUP_URL = 'https://werkenbijhiltermann.recruitee.com/o/qa-engineer';
const WORKDAY_URL =
  'https://salesforce.wd12.myworkdayjobs.com/External_Career_Site/job/California---San-Francisco/SMB-Account-Executive-Data-Foundations--Informatica---MuleSoft-_JR347125';
const WIZARD_TITLE = 'Apply Manually — Salesforce';

/** In-page evaluate sources the production code ships (driver.ts):
 *  - consent wall  : findConsentDismissButton → 'onetrust'
 *  - apply probe   : findApplyCandidateOnPage's inline fn → 'hrefRe'
 *  - continue find : findContinueCandidate → 'continue without an account'
 *  - scrape        : collectFields → 'fillableControls'
 */
function makePopupFlowPages() {
  const pages: Record<string, unknown>[] = [];
  const madePopup = { value: false };
  const makePage = (opts: {
    url: string;
    title: string;
    applyCandidate: boolean;
    formResult: unknown;
  }) => {
    const page: Record<string, unknown> = {
      url: () => opts.url,
      isClosed: () => false,
      goto: async () => {},
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      frames: () => [],
      screenshot: async () => Buffer.from('png'),
      locator: ((_selector: string) => {
        const el = {
          count: async () => 1,
          first: () => el,
          fill: async () => {},
          click: async () => {
            // the click opens the destination in a popup tab (arbeitnow)
            if (!madePopup.value) {
              madePopup.value = true;
              pages.push(makePage({ url: POPUP_URL, title: 'QA Engineer — Hiltermann', applyCandidate: false, formResult: POPUP_FORM }));
            }
          },
          evaluate: async () => 'input',
          getAttribute: async () => 'text',
          selectOption: async () => {},
          setInputFiles: async () => {},
          press: async () => {},
          pressSequentially: async () => {},
          allTextContents: async () => [],
          evaluateAll: async () => []
        };
        return el;
      }) as never,
      evaluate: (async (fn: unknown) => {
        const src = String(fn);
        // ORDER MATTERS: collectFields's own source contains the string
        // 'onetrust' (its CONSENT regex) — the scrape sniff must win.
        if (src.includes('fillableControls')) return opts.formResult; // scrape
        if (src.includes('onetrust')) return null; // no consent wall
        if (src.includes('hrefRe')) {
          return opts.applyCandidate
            ? {
                text: 'Apply Now',
                href: `${opts.url}/apply`,
                selector: `a[href="${opts.url}/apply"]`
              }
            : null;
        }
        if (src.includes('document.title')) return opts.title;
        return null;
      }) as never
    };
    return page;
  };
  const POPUP_FORM = {
    ok: true,
    fields: [
      { id: 'first_name', label: 'First Name', nameAttr: 'first_name', type: 'text', required: true },
      { id: 'last_name', label: 'Last Name', nameAttr: 'last_name', type: 'text', required: true },
      { id: 'email', label: 'Email', nameAttr: 'email', type: 'email', required: true }
    ],
    submitText: 'Submit Application'
  };
  const main = makePage({ url: LISTING_URL, title: 'QA Engineer — Arbeitnow', applyCandidate: true, formResult: { ok: true, fields: [], submitText: '' } });
  pages.push(main);
  return pages;
}

describe('#551 arbeitnow: the agent adopts the Apply popup as its working page', () => {
  it('a hop click that opens a popup continues the flow ON the popup (form target = popup url)', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'j551a', title: 'QA Engineer', company: 'Hiltermann Lease BV', url: LISTING_URL, source: 'arbeitnow' });
    const pages = makePopupFlowPages();
    const activities: { operation?: string; detail?: string }[] = [];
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
      onActivity: (a: { operation?: string; detail?: string }) => {
        activities.push(a);
      },
      llmCall: async () => '{"mappings":{}}',
      realismDeps: { rng: () => 0.5, delay: async () => {} } as never,
      launchContext: async () =>
        ({
          newPage: async () => pages[0],
          close: async () => {},
          pages: async () => pages as never
        }) as never
    } as never);
    await agent.processJob('j551a');
    const row = store.getByJobId('j551a');
    expect(payload).not.toBeNull();
    expect(payload!.formTarget!.url).toBe(POPUP_URL);
    expect(row?.state === 'awaiting-review' || row?.state === 'submitted').toBe(true);
    store.close();
  });
});

/** Workday flow: the Apply anchor is clicked but the SPA does not advance;
 * the Start-Your-Application modal mounts LATE (probe 1: absent, probe 2:
 * present) with the applyManually anchor; clicking it lands on the wizard
 * which renders after the (tiny) opening deadline would have expired. */
function makeWorkdayFlowPage() {
  let continueProbe = 0;
  let onWizard = false;
  let modalOpen = false;
  const page: Record<string, unknown> = {
    url: () => (onWizard ? `${WORKDAY_URL}/apply/applyManually` : WORKDAY_URL),
    isClosed: () => false,
    goto: async () => {},
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    frames: () => [],
    screenshot: async () => Buffer.from('png'),
    locator: ((_selector: string) => {
      const el = {
        count: async () => 1,
        first: () => el,
        fill: async () => {},
        click: async () => {
          // the applyManually click navigates the SPA to the guest wizard;
          // the Apply anchor click only opens the Start-Your-Application modal
          if (_selector.includes('applyManually')) onWizard = true;
          else modalOpen = true;
        },
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {},
        setInputFiles: async () => {},
        press: async () => {},
        pressSequentially: async () => {},
        allTextContents: async () => [],
        evaluateAll: async () => []
      };
      return el;
    }) as never,
    evaluate: (async (fn: unknown) => {
      const src = String(fn);
      // ORDER MATTERS: collectFields's own source contains 'onetrust' — the
      // scrape sniff must win before the consent-wall sniff.
      if (src.includes('fillableControls')) {
        // scrape: the wizard's form once mounted, nothing before
        return onWizard
          ? {
              ok: true,
              fields: [
                { id: 'first_name', label: 'First Name', nameAttr: 'first_name', type: 'text', required: true },
                { id: 'last_name', label: 'Last Name', nameAttr: 'last_name', type: 'text', required: true },
                { id: 'email', label: 'Email', nameAttr: 'email', type: 'email', required: true },
                { id: 'phone', label: 'Phone', nameAttr: 'phone', type: 'tel', required: false }
              ],
              submitText: 'Next'
            }
          : { ok: true, fields: [], submitText: '' };
      }
      if (src.includes('onetrust')) return null;
      if (src.includes('hrefRe')) {
        // the Apply anchor: present until the wizard mounts
        return onWizard
          ? null
          : { text: 'Apply', href: `${WORKDAY_URL}/apply`, selector: `a[href="${WORKDAY_URL}/apply"]` };
      }
      if (src.includes('continue without an account')) {
        // the modal mounts late: first probe misses, second finds applyManually
        continueProbe += 1;
        if (!modalOpen || continueProbe < 2 || onWizard) return null;
        return {
          text: 'Apply Manually',
          href: `${WORKDAY_URL}/apply/applyManually`,
          selector: '[data-automation-id="applyManually"]'
        };
      }
      if (src.includes('document.title')) return WIZARD_TITLE;
      return null;
    }) as never
  };
  return page;
}

describe('#551 workday: late modal + wizard mount still reach the form', () => {
  it('polls for the guest/continue control and extends the deadline so the wizard form is reached', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'j551w', title: 'SMB AE', company: 'Salesforce', url: WORKDAY_URL, source: 'workday' });
    const page = makeWorkdayFlowPage();
    const activities: { operation?: string; detail?: string }[] = [];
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
      onActivity: (a: { operation?: string; detail?: string }) => {
        activities.push(a);
      },
      llmCall: async () => '{"mappings":{}}',
      // 150ms OPENING budget: without the continue-deadline extension the
      // wizard's mount can never fit and the row dies "didn't load a form".
      openingDeadlineMs: 150,
      realismDeps: { rng: () => 0.5, delay: async () => {} } as never,
      launchContext: async () => ({ newPage: async () => page, close: async () => {} } as never)
    } as never);
    await agent.processJob('j551w');
    const row = store.getByJobId('j551w');
    const clicked = activities.some(
      (a) => a.operation === 'clickContinue' && /apply manually/i.test(a.detail ?? '')
    );
    expect(clicked).toBe(true); // the late modal was found by polling
    expect(payload).not.toBeNull(); // the form was reached
    expect(payload!.formTarget!.url).toContain('/apply/applyManually');
    expect(row?.state === 'awaiting-review' || row?.state === 'submitted').toBe(true);
    store.close();
  });
});
