import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  findApplyCandidate,
  findContinueCandidate,
  findConsentDismissButton,
  MAX_APPLY_HOPS,
  applyCandidateToSelector
} from '../src/main/apply-hop';

/**
 * Issue #109 — APPLY-HOP navigation. Every pool ATS posting URL is a landing
 * page; the application form is 1-2 clicks deeper. The agent must find and
 * click Apply-type buttons/links (text "Apply", role button/link, href
 * /apply|applyUrl) — including inside child frames (iCIMS #icims_content_iframe)
 * — then re-run waitForFormReady. Up to MAX_APPLY_HOPS (Workday needs
 * Apply → "Apply manually").
 */

const LANDING_HTML = `
<html><body>
  <header><nav><a href="/jobs">All jobs</a></nav></header>
  <main>
    <h1>Senior Engineer</h1>
    <p>Great role at a great company.</p>
    <a id="apply-btn" href="/jobs/123/apply">Apply</a>
    <button id="save">Save</button>
  </main>
</body></html>`;

describe('issue #109 — apply-hop candidate detection', () => {
  it('allows up to two hops (Workday Apply → Apply manually)', () => {
    expect(MAX_APPLY_HOPS).toBe(2);
  });

  it('finds an Apply link on a formless landing page', () => {
    const dom = new JSDOM(LANDING_HTML);
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
    expect(c!.text).toMatch(/apply/i);
    expect(c!.href).toContain('/apply');
  });

  it('finds an Apply button with role=button and no href', () => {
    const dom = new JSDOM(
      '<html><body><div role="button" id="x">Apply to this job</div></body></html>'
    );
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
    expect(c!.text.toLowerCase()).toContain('apply');
  });

  it('finds a plain <button> whose text is Apply', () => {
    const dom = new JSDOM(
      '<html><body><button data-automation-id="ApplyButton">Apply</button></body></html>'
    );
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
  });

  it('matches applyUrl-style hrefs even when the label is not exactly Apply', () => {
    const dom = new JSDOM(
      '<html><body><a href="/job/1?applyUrl=https%3A%2F%2Fother.example%2Fapp">Start your application</a></body></html>'
    );
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
    expect(c!.href).toContain('applyUrl');
  });

  it('returns null on a page with no apply-type controls', () => {
    const dom = new JSDOM(
      '<html><body><a href="/jobs">Back</a><button>Save</button><button>Search</button></body></html>'
    );
    expect(findApplyCandidate(dom.window.document)).toBeNull();
  });

  it('does not mistake a search box or share link for Apply', () => {
    const dom = new JSDOM(
      '<html><body><input placeholder="Search jobs"><a href="/share">Share</a><button>Search</button></body></html>'
    );
    expect(findApplyCandidate(dom.window.document)).toBeNull();
  });

  it('finds the Apply control inside a same-origin iframe (iCIMS #icims_content_iframe)', () => {
    const dom = new JSDOM(
      '<html><body><iframe id="icims_content_iframe"></iframe></body></html>'
    );
    const iframe = dom.window.document.querySelector('iframe')!;
    iframe.contentDocument!.open();
    iframe.contentDocument!.write(
      '<html><body><a class="iCIMS_ApplicationLink" href="/jobs/1/apply">Apply</a></body></html>'
    );
    iframe.contentDocument!.close();
    // The caller probes each frame document; the inner doc must yield a hit.
    const inner = iframe.contentDocument!;
    const c = findApplyCandidate(inner);
    expect(c).not.toBeNull();
    expect(c!.text).toMatch(/apply/i);
  });

  it('builds a Playwright-usable selector for the candidate', () => {
    const dom = new JSDOM(LANDING_HTML);
    const c = findApplyCandidate(dom.window.document)!;
    const sel = applyCandidateToSelector(c);
    const found = dom.window.document.querySelector(sel);
    expect(found?.id).toBe('apply-btn');
  });

  it('prefers an Apply link over later non-apply buttons', () => {
    const dom = new JSDOM(
      '<html><body><button>Save</button><a href="/jobs/1/apply">Apply</a></body></html>'
    );
    const c = findApplyCandidate(dom.window.document)!;
    expect(c.href).toContain('/apply');
  });
});

/**
 * Issue #512 — APPLY-HOP extension (apply-hop-extend). Recorded anatomies from
 * the #510 matrix (comment 8170435060). Three hop-stage behaviors:
 *  A) broaden cookie-consent dismissal (Workable/BambooHR overlays),
 *  B) Workday guest/continue interstitial — take "continue without account",
 *  C) board pages (Arbeitnow) follow the outbound employer-ATS link.
 */

describe('issue #512A — consent-wall dismissal (Workable/BambooHR overlays)', () => {
  it('matches a Workable-style cookie banner button via text (Got it / I accept)', () => {
    const dom = new JSDOM(
      '<html><body><div class="cookie-banner"><button>Got it!</button></div>' +
        '<button id="apply-btn">Apply for this job</button></body></html>'
    );
    const banner = findConsentDismissButton(dom.window.document);
    expect(banner).not.toBeNull();
    expect(banner!.textContent!.trim()).toMatch(/got it/i);
  });

  it('matches an accept-cookies / OneTrust close button', () => {
    const dom = new JSDOM(
      '<html><body><div id="onetrust-banner-sdk"><button id="onetrust-close-btn-ui" aria-label="Close">Accept cookies</button></div></body></html>'
    );
    const btn = findConsentDismissButton(dom.window.document);
    expect(btn).not.toBeNull();
  });

  it('does not treat an unrelated button as a consent wall', () => {
    const dom = new JSDOM(
      '<html><body><button id="save">Save</button><button id="login">Log in</button></body></html>'
    );
    expect(findConsentDismissButton(dom.window.document)).toBeNull();
  });
});

describe('issue #512B — Workday sign-in-or-continue interstitial', () => {
  const WORKDAY_SHEET = `
<html><body>
  <div data-automation-id="authenticationPage">
    <h2>Let's verify it's you</h2>
    <button data-automation-id="logInButton">Sign in</button>
    <a href="/continue" data-automation-id="continue">Continue</a>
  </div>
</body></html>`;

  it('finds the guest/continue control, not the Sign-in button', () => {
    const dom = new JSDOM(WORKDAY_SHEET);
    const c = findContinueCandidate(dom.window.document);
    expect(c).not.toBeNull();
    expect(c!.text).toMatch(/continue/i);
    expect(c!.text.toLowerCase()).not.toMatch(/sign in/i);
  });

  it('matches an explicit "continue without account / apply now" guest path', () => {
    const dom = new JSDOM(
      '<html><body><div data-automation-id="auth"><button>Sign in with Workday account</button>' +
        '<a href="/apply" aria-label="Continue without an account">Continue as guest</a></div></body></html>'
    );
    const c = findContinueCandidate(dom.window.document);
    expect(c).not.toBeNull();
    expect(c!.text).toMatch(/guest|continue/i);
  });

  it('returns null when only a sign-in path exists (no guest option)', () => {
    const dom = new JSDOM(
      '<html><body><div data-automation-id="auth"><button>Sign in</button></div></body></html>'
    );
    expect(findContinueCandidate(dom.window.document)).toBeNull();
  });
});

describe('issue #512C — job-board outbound application link (Arbeitnow)', () => {
  const BOARD_PAGE = `
<html><body>
  <main>
    <h1>Customer Success Manager</h1>
    <a id="apply" href="https://employer.example.com/careers/123/apply">Apply now</a>
    <a href="/blog/why-we-hire-for-potential">Read our blog</a>
    <a href="/about">About</a>
  </main>
</body></html>`;

  it('follows the outbound employer-ATS application link on a board page', () => {
    const dom = new JSDOM(BOARD_PAGE);
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
    // The apply affordance must point at the external employer form.
    expect(c!.href).toMatch(/^https:\/\/employer\.example\.com/i);
  });

  it('does not mistake a blog/article or about link for the outbound apply', () => {
    const dom = new JSDOM(
      '<html><body><a href="/blog/intro">Our blog</a><a href="/about">About us</a></body></html>'
    );
    expect(findApplyCandidate(dom.window.document)).toBeNull();
  });

  it('does not pick an "Applying for …" blog/article link over a real Apply Now button (arbeitnow #510)', () => {
    const dom = new JSDOM(
      '<html><body><main><h1>SAP SuccessFactors Berater</h1>' +
        '<a href="/blog/applying-for-german-citizenship">Applying for German Citizenship</a>' +
        '<a href="/blog/how-long-to-live-in-germany">How long do you need to live in Germany</a>' +
        '<a id="apply-now" href="/jobs/companies/employer/sap-.../apply">Apply Now</a>' +
        '</main></body></html>'
    );
    const c = findApplyCandidate(dom.window.document)!;
    // Must land on the Apply Now affordance, never the blog/article links.
    expect(c).not.toBeNull();
    expect(c.href).toContain('apply');
    expect(c.text).toMatch(/^apply/i);
    expect(c.href).not.toMatch(/apply.*-.*(german|citizenship|germany)/i);
  });
});
