import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { findApplyCandidates, stampFirstApplyCandidate, APPLY_CANDIDATE_ATTR } from '../src/main/form-readiness';
import { navigateApplyHops, MAX_APPLY_HOPS, scrapeFields } from '../src/main/apply-agent';

/**
 * Issue #109 — Apply-hop navigation + formless scraping.
 *
 * Fixtures follow the issue's acceptance criteria:
 *  - landing page (no form) with an Apply link → clicking it lands on a form page
 *  - formless apply page (bare React-style inputs, no <form> tag)
 * Workday needs 2 hops; ADP/iCIMS need 1.
 */

/** Fake page whose "document" swaps after a click, simulating navigation. */
function landingThenFormPage(opts: { landingHtml: string; formHtml: string; applyHopsNeeded: number }) {
  const dom = new JSDOM(opts.landingHtml, { url: 'https://example.com/job/1' });
  const formDom = new JSDOM(opts.formHtml, { url: 'https://example.com/job/1/apply' });
  let current: 'landing' | 'form' = 'landing';
  let clicks = 0;
  const doc = () => (current === 'landing' ? dom.window.document : formDom.window.document);
  const page = {
    url: () => (current === 'landing' ? 'https://example.com/job/1' : 'https://example.com/job/1/apply'),
    evaluate: async (fn: () => unknown) => {
      const g = globalThis as { document?: unknown };
      const prev = g.document;
      g.document = doc();
      try {
        return fn();
      } finally {
        if (prev === undefined) delete g.document;
        else g.document = prev;
      }
    },
    click: async (selector: string) => {
      const el = doc().querySelector(selector);
      if (!el) throw new Error('not clickable: ' + selector);
      clicks++;
      // Simulate: each click navigates one hop toward the form.
      if (clicks >= opts.applyHopsNeeded) current = 'form';
    }
  };
  return { page, state: () => ({ current, clicks }) };
}

const LANDING = `<html><body><h1>Senior Engineer</h1>
  <a href="/job/1/apply">Apply</a></body></html>`;
const FORM = `<html><body><form><input name="email" type="email"><input name="name"></form></body></html>`;
const FORMLESS = `<html><body>
  <label>First name <input name="firstName"></label>
  <label>Last name <input name="lastName"></label>
  <label>Email <input name="email" type="email"></label>
  <textarea name="cover"></textarea>
  <select name="country"><option>US</option></select>
</body></html>`;

describe('issue #109 — findApplyCandidates (pure DOM)', () => {
  it('finds an Apply link on a landing page', () => {
    const dom = new JSDOM(LANDING, { url: 'https://example.com/job/1' });
    const c = findApplyCandidates(dom.window.document);
    expect(c.length).toBeGreaterThanOrEqual(1);
    expect(c[0].text).toMatch(/apply/i);
    expect(c[0].href).toBe('/job/1/apply');
  });

  it('finds apply-href anchors with no apply text (icon-only links)', () => {
    const dom = new JSDOM('<a href="/applyUrl?id=1"><img alt="go"></a>', { url: 'https://x/' });
    expect(findApplyCandidates(dom.window.document).length).toBe(1);
  });

  it('finds nothing on a page without apply entry points', () => {
    const dom = new JSDOM('<button>Save search</button><a href="/jobs">Browse</a>', { url: 'https://x/' });
    expect(findApplyCandidates(dom.window.document)).toEqual([]);
  });
});

describe('issue #109 — stampFirstApplyCandidate (in-page)', () => {
  it('stamps the first candidate and returns a clickable selector', () => {
    const dom = new JSDOM(LANDING, { url: 'https://example.com/job/1' });
    const g = globalThis as { document?: unknown };
    const prev = g.document;
    g.document = dom.window.document;
    try {
      const sel = stampFirstApplyCandidate();
      expect(sel).toBe(`[${APPLY_CANDIDATE_ATTR}="1"]`);
      expect(dom.window.document.querySelector(sel!)).toBeTruthy();
    } finally {
      if (prev === undefined) delete g.document;
      else g.document = prev;
    }
  });

  it('returns null when there is no candidate', () => {
    const dom = new JSDOM('<button>Next</button>', { url: 'https://x/' });
    const g = globalThis as { document?: unknown };
    const prev = g.document;
    g.document = dom.window.document;
    try {
      expect(stampFirstApplyCandidate()).toBeNull();
    } finally {
      if (prev === undefined) delete g.document;
      else g.document = prev;
    }
  });
});

describe('issue #109 — navigateApplyHops', () => {
  it('one hop: ADP-style landing → apply click → form page', async () => {
    const { page, state } = landingThenFormPage({ landingHtml: LANDING, formHtml: FORM, applyHopsNeeded: 1 });
    const details: string[] = [];
    const hops = await navigateApplyHops(page as never, 'job1', (d) => details.push(d), 1);
    expect(hops).toBe(1);
    expect(state().current).toBe('form');
    expect(details.length).toBe(1);
  });

  it('two hops: Workday-style landing needs both clicks', async () => {
    const { page, state } = landingThenFormPage({ landingHtml: LANDING, formHtml: FORM, applyHopsNeeded: 2 });
    const hops = await navigateApplyHops(page as never, 'job1', () => {}, MAX_APPLY_HOPS);
    expect(hops).toBe(2);
    expect(state().current).toBe('form');
  });

  it('returns 0 when the page has no apply entry', async () => {
    const dom = new JSDOM('<p>dead end</p>', { url: 'https://x/' });
    const page = {
      url: () => 'https://x/',
      evaluate: async (fn: () => unknown) => {
        const g = globalThis as { document?: unknown };
        const prev = g.document;
        g.document = dom.window.document;
        try { return fn(); } finally { if (prev === undefined) delete g.document; else g.document = prev; }
      },
      click: async () => { throw new Error('nothing to click'); }
    };
    expect(await navigateApplyHops(page as never, 'job1')).toBe(0);
  });

  it('stops hopping once a form-bearing page is reached by caller readiness — hops cap respected', async () => {
    const { page } = landingThenFormPage({ landingHtml: LANDING, formHtml: FORM, applyHopsNeeded: 1 });
    const hops = await navigateApplyHops(page as never, 'job1', () => {}, MAX_APPLY_HOPS);
    // Second hop finds no candidate on the form page (no Apply link left) → stops at 1.
    expect(hops).toBe(1);
  });
});

describe('issue #109 — formless scraping', () => {
  it('scrapeFields collects bare inputs when there is no <form> (Workday-style)', async () => {
    const dom = new JSDOM(FORMLESS, { url: 'https://example.com/apply' });
    const page = {
      evaluate: async (fn: () => unknown) => {
        const g = globalThis as { document?: unknown };
        const prev = g.document;
        g.document = dom.window.document;
        try { return fn(); } finally { if (prev === undefined) delete g.document; else g.document = prev; }
      }
    };
    const r = await scrapeFields(page as never);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.fields.map((f) => f.id).sort()).toEqual(['country', 'cover', 'email', 'firstName', 'lastName']);
  });

  it('still prefers form-wrapped controls when a form exists (regression)', async () => {
    const dom = new JSDOM('<input name="stray"><form><input name="email"></form>', { url: 'https://x/' });
    const page = {
      evaluate: async (fn: () => unknown) => {
        const g = globalThis as { document?: unknown };
        const prev = g.document;
        g.document = dom.window.document;
        try { return fn(); } finally { if (prev === undefined) delete g.document; else g.document = prev; }
      }
    };
    const r = await scrapeFields(page as never);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.fields.map((f) => f.id)).toEqual(['email']);
  });
});
