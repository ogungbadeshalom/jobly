import { describe, it, expect } from 'vitest';
import { scrapeFields, fillOne } from '../src/main/apply-agent';

/**
 * Live iCIMS verification (issue #104): the apply form lives inside
 * #icims_content_iframe. Playwright's page.evaluate / page.locator do NOT
 * pierce iframes, so the agent must (a) scrape across frames and (b) fill
 * through the frame that actually holds the field.
 *
 * Fake page: main frame has no form (only the job-search shell), a
 * same-origin child frame holds the application form.
 */

interface FakeFrame {
  url: string;
  evaluate: (fn: (arg: unknown) => unknown, arg?: unknown) => Promise<unknown>;
  locator: (sel: string) => {
    count: () => Promise<number>;
    first: () => unknown;
    evaluate: (fn: (el: unknown) => unknown) => Promise<unknown>;
    getAttribute: (attr: string) => Promise<string | null>;
    fill: (v: string) => Promise<void>;
    pressSequentially: (v: string, o?: { delay?: number }) => Promise<void>;
    selectOption: (v: string) => Promise<void>;
    allTextContents: () => Promise<string[]>;
  };
}

function fakeFrame(opts: {
  url: string;
  formResult?: unknown;
  hasTarget?: boolean;
  filled?: string[];
  typed?: string[];
}): FakeFrame {
  const locator = (sel: string) => {
    const el = {
      count: async () => (opts.hasTarget ? 1 : 0),
      first: () => el,
      evaluate: async () => (opts.hasTarget ? 'INPUT' : null),
      getAttribute: async () => (opts.hasTarget ? 'text' : null),
      fill: async (v: string) => {
        opts.filled?.push(`${sel}=${v}`);
      },
      pressSequentially: async (v: string) => {
        opts.typed?.push(`${sel}=${v}`);
      },
      selectOption: async () => {},
      allTextContents: async () => []
    };
    return el;
  };
  return {
    url: opts.url,
    evaluate: async () => opts.formResult ?? { ok: false, error: 'no form found on page' },
    locator
  };
}

function fakeMultiFramePage(main: FakeFrame, child: FakeFrame): {
  frames: () => FakeFrame[];
  evaluate: (fn: (arg: unknown) => unknown, arg?: unknown) => Promise<unknown>;
  locator: (sel: string) => unknown;
} {
  return {
    frames: () => [main, child],
    // main-frame evaluate: the scrape's legacy single-document path
    evaluate: (fn: (arg: unknown) => unknown, arg?: unknown) => main.evaluate(fn, arg),
    locator: () => {
      throw new Error('main frame has no such element');
    }
  };
}

describe('issue #104 — frame-aware scrape and fill', () => {
  it('scrapeFields finds the form inside a child frame when the main frame has none', async () => {
    const main = fakeFrame({ url: 'https://x.icims.com/jobs/1/login' });
    const child = fakeFrame({
      url: 'https://x.icims.com/jobs/1/login?in_iframe=1',
      formResult: {
        ok: true,
        fields: [{ id: 'email', label: 'Email', nameAttr: 'css_loginName', type: 'email', required: true }],
        submitText: 'Next'
      }
    });
    const page = fakeMultiFramePage(main, child);
    const result = await scrapeFields(page as never);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.fields.map((f) => f.id)).toEqual(['email']);
  });

  it('fillOne types through the child frame when the main frame lacks the field (clear-first, then press per char)', async () => {
    const filled: string[] = [];
    const typed: string[] = [];
    const main = fakeFrame({ url: 'https://x.icims.com/jobs/1/login' });
    const child = fakeFrame({
      url: 'https://x.icims.com/jobs/1/login?in_iframe=1',
      hasTarget: true,
      filled,
      typed
    });
    const page = fakeMultiFramePage(main, child);
    const res = await fillOne(page as never, 'email', 'a@b.c');
    expect(res.ok).toBe(true);
    // Issue #434: attribute-form selector — valid for ANY id (the old #email
    // half was invalid CSS for digit-leading ids like Ashby's UUID handles) —
    // combined with the r17 clear-first + per-char typing contract.
    expect(filled).toEqual(['[name="email"], [id="email"]=']); // clear-first
    expect(typed).toEqual(['[name="email"], [id="email"]=a@b.c']);
  });

  it('fillOne still types on a plain single-frame page (regression)', async () => {
    const filled: string[] = [];
    const typed: string[] = [];
    const page = fakeFrame({ url: 'https://example.com/apply', hasTarget: true, filled, typed });
    // no frames() method at all — legacy fake pages look like this
    const res = await fillOne(page as never, 'email', 'a@b.c');
    expect(res.ok).toBe(true);
    expect(filled.length).toBe(1); // the clear
    expect(typed.length).toBe(1); // the typed value
  });
});
