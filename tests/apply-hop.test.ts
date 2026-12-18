import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  findApplyCandidate,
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
