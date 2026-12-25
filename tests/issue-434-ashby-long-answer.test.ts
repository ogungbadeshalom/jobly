import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { fillOne } from '../src/main/driver';
import { fieldSelector } from '../src/main/field-selector';
import { fillWithReadback, type LadderState } from '../src/main/dom-readback';
import { collectFields } from '../src/main/form-collect';

/**
 * Issue #434 (e2e-qa r17, CRITICAL): Ashby long-answer (essay) fields could
 * not be filled by the fill ladder — every Ashby form with essays ended
 * needs-human, submission impossible even with the answers supplied through
 * the review seam.
 *
 * Root cause (live Ashby DOM, jobs.ashbyhq.com/joko application form): the
 * essays are plain <textarea> elements whose id AND name are the question's
 * UUID — e.g. id="69fc95e0-d1ae-4a62-952f-7b506e604262". The ladder locates
 * fields via `[name="<id>"], #<id>` — but an id selector CANNOT start with a
 * digit in CSS, so `#69fc95e0-…` is invalid and the WHOLE selector list
 * throws; fillOne's catch reported ok:false for every digit-leading UUID
 * (≈half of all UUIDs). The review-answer path (fillWithReadback) used the
 * bare id as the selector — a tag-name lookup that matches nothing at all.
 *
 * The contract: fillOne and the readback ladder resolve a scraped field id
 * through ONE shared selector — quoted attribute form, valid for any id —
 * and the scrape's ids must resolve against the real DOM through it.
 */

const ESSAY_UUID = '69fc95e0-d1ae-4a62-952f-7b506e604262';
const LINKEDIN_UUID = 'd6663b7f-3bae-40de-abdc-855fa47c3b0f';

describe('issue #434 — the shared field selector is valid CSS for ANY scraped id', () => {
  it('a digit-leading UUID id (Ashby essay) produces a querySelector-valid selector', () => {
    const sel = fieldSelector(ESSAY_UUID);
    // both halves quoted-attribute — no #ident that digit-leading ids break
    expect(sel).toBe(`[name="${ESSAY_UUID}"], [id="${ESSAY_UUID}"]`);
    // and it actually parses as CSS (the old #… form throws on parse)
    const probe = new JSDOM('<html><body><div></div></body></html>');
    expect(() => probe.window.document.querySelector(sel)).not.toThrow();
  });
});

describe('issue #434 — fillOne reaches Ashby long-answer textareas', () => {
  /** Fake page that only "has" the essay textarea when asked for a selector
   * that a real page would resolve — mirroring Playwright's behavior. Accepts
   * BOTH selector shapes the pipeline has used (the attribute form from this
   * fix and the legacy `[name="…"], #…` form) and records every value that
   * reached the field through fill-or-type, so the assertion pins the
   * BEHAVIOR (the essay lands on the widget) rather than the typing
   * mechanics (which are #435's concern). */
  function fakePageWithField(uuid: string, typed: string[]) {
    const validSels = [
      `[name="${uuid}"], [id="${uuid}"]`,
      `[name="${uuid}"], #${uuid}`
    ];
    const page = {
      url: () => 'https://jobs.ashbyhq.com/x/apply',
      isClosed: () => false,
      locator: (sel: string) => {
        const has = validSels.includes(sel);
        const el = {
          count: async () => (has ? 1 : 0),
          first: () => el,
          click: async () => {},
          press: async () => {},
          evaluate: async () => 'textarea',
          getAttribute: async () => null,
          fill: async (v: string) => {
            if (v !== '') typed.push(`${uuid}=${v}`);
          },
          pressSequentially: async (v: string) => {
            typed.push(`${uuid}=${v}`);
          },
          selectOption: async () => {},
          setInputFiles: async () => {},
          allTextContents: async () => [],
          evaluateAll: async () => []
        };
        return el;
      },
      evaluate: async () => null,
      screenshot: async () => Buffer.from('png'),
      waitForTimeout: async () => {}
    };
    return page;
  }

  it('types the essay into the digit-leading-UUID textarea', async () => {
    const typed: string[] = [];
    const page = fakePageWithField(ESSAY_UUID, typed);
    const res = await fillOne(
      page as never,
      ESSAY_UUID,
      'Shipped the on-call revamp; my contribution was the paging model.',
      { rng: () => 0.5, delay: async () => {} }
    );
    expect(res.ok).toBe(true);
    // the essay VALUE reached the widget through the fixed selector
    expect(typed.join('|')).toContain(
      `${ESSAY_UUID}=Shipped the on-call revamp; my contribution was the paging model.`
    );
  });

  it('a plain id still resolves through the same selector (regression)', async () => {
    const typed: string[] = [];
    const page = fakePageWithField('email' as string, typed);
    // the fake only "has" the field through the shared selector
    const res = await fillOne(page as never, 'email', 'ada@example.com');
    expect(res.ok).toBe(true);
    expect(typed.join('|')).toContain('email=ada@example.com');
  });
});

describe('issue #434 — the review-answer ladder resolves the essay handle', () => {
  it('fillWithReadback fills and verifies a digit-leading-UUID essay without rungs', async () => {
    const sel = fieldSelector(ESSAY_UUID);
    const fields: Record<string, { value: string }> = {
      [sel]: { value: '' }
    };
    const page = {
      keyboard: { insertText: async () => {} },
      evaluate: async (_fn: unknown, arg: unknown) => {
        const a = arg as { kind: string; sel: string; value?: string };
        if (a.kind === 'readback') {
          const f = fields[a.sel];
          if (!f) return { found: false };
          return {
            found: true,
            value: f.value,
            selectedLabel: null,
            ariaInvalid: false,
            valid: true,
            alertText: null,
            identity: `textarea#${ESSAY_UUID}`,
            occludedBy: null
          };
        }
        if (a.kind === 'nativeSet') {
          const f = fields[a.sel];
          if (!f) return false;
          f.value = a.value as string;
          return true;
        }
        return null;
      },
      locator: (s: string) => {
        const has = s === sel;
        const el = {
          count: async () => (has ? 1 : 0),
          first: () => el,
          click: async () => {},
          press: async () => {},
          fill: async (v: string) => {
            if (has) fields[sel].value = v;
          },
          type: async (v: string) => {
            if (has) fields[sel].value = v;
          }
        };
        return el;
      }
    };
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(
      page as never,
      ESSAY_UUID,
      'I lead the migration to the event-sourced billing service.',
      state
    );
    expect(res.ok).toBe(true);
    expect(fields[sel].value).toBe(
      'I lead the migration to the event-sourced billing service.'
    );
    // the readback queried the SAME selector the fill used — no drift
    expect(state.nativeSets).toEqual([]);
  });
});

describe('issue #434 — scraped Ashby handles resolve against the real DOM', () => {
  /** Ashby form structure transcribed from the live Joko application DOM. */
  function ashbyEssayDom(): { dom: JSDOM; essayId: string } {
    const dom = new JSDOM(
      `<html><body>
        <div id="form" role="tabpanel">
          <div class="ashby-application-form-field-entry">
            <label for="_systemfield_email">Email</label>
            <input id="_systemfield_email" name="_systemfield_email" type="email">
          </div>
          <div class="ashby-application-form-field-entry">
            <label for="${LINKEDIN_UUID}">LinkedIn</label>
            <input id="${LINKEDIN_UUID}" name="${LINKEDIN_UUID}" type="text">
          </div>
          <div class="ashby-application-form-field-entry">
            <label for="${ESSAY_UUID}">What makes Joko special according to you?</label>
            <textarea id="${ESSAY_UUID}" name="${ESSAY_UUID}" placeholder="Type here..."></textarea>
          </div>
        </div>
      </body></html>`
    );
    return { dom, essayId: ESSAY_UUID };
  }

  it('the scrape captures the essay and fieldSelector(id) finds its widget', () => {
    const { dom, essayId } = ashbyEssayDom();
    const r = collectFields(dom.window.document);
    const essay = r.fields.find((f) => f.type === 'textarea');
    expect(essay).toBeDefined();
    // the scraped handle IS the UUID name/id
    expect(essay!.id).toBe(essayId);
    expect(essay!.label).toBe('What makes Joko special according to you?');
    // and the shared selector resolves the REAL widget in the same document
    const el = dom.window.document.querySelector(fieldSelector(essay!.id));
    expect(el).not.toBeNull();
    expect((el as Element).tagName).toBe('TEXTAREA');
  });

  it('a digit-leading LinkedIn uuid resolves too (the old #… form threw for it)', () => {
    const { dom } = ashbyEssayDom();
    const el = dom.window.document.querySelector(fieldSelector(LINKEDIN_UUID));
    expect(el).not.toBeNull();
  });
});
