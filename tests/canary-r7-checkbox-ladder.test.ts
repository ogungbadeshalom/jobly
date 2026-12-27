import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { fillOne } from '../src/main/driver';
import { CHECKBOX_CLICK_SCRIPT } from '../src/main/managed-widget';
import { REQUIRED_EMPTY_SCRIPT } from '../src/main/driver';
import type { Page } from 'playwright-core';

/**
 * Canary round 7, defect C (the QA session's live diagnosis on #463): the
 * CHECKBOX fill ladder has no label-match rung. The Radix checkboxes stay
 * 0×0 even with the form open; the ladder's clicks never land (the typing
 * path's fill/pressSequentially throw on the hidden input — actionability);
 * checkValidity() stays false → the honest refusal. The RADIOS have the
 * label-match rung (driveRadioChoice, the r18/r20 measured-anatomy fix);
 * the checkboxes need the same treatment.
 *
 * The measured Radix anatomy (mirrored in the fixture): the real
 * <input type=checkbox> is visually hidden (0×0, opacity 0) and the styled
 * LABEL carries the interaction — clicking the LABEL toggles the input.
 *
 * Same-anatomy second half: REQUIRED_EMPTY_SCRIPT counts a required consent
 * checkbox as FILLED (checkboxes carry value="on" even unchecked), so the
 * required-coverage gate was blind to an unchecked consent — the ladder fix
 * alone would let the next run submit without it.
 */

const CONSENT_HTML = `
  <div class="radix-field">
    <input type="checkbox" id="consent-cv" name="consent" required
           style="position:absolute;width:0px;height:0px;opacity:0;pointer-events:none;border:0;">
    <label for="consent-cv" class="radix-label">
      <button type="button" role="checkbox" aria-checked="false"><span class="indicator"></span></button>
      <span class="label-text">I consent to my data being processed</span>
    </label>
  </div>`;

const GROUP_HTML = `
  <div class="radix-field">
    <div class="radix-option">
      <input type="checkbox" id="opt-relocate" name="mobility"
             style="position:absolute;width:0px;height:0px;opacity:0;pointer-events:none;border:0;">
      <label for="opt-relocate"><span class="label-text">Relocate</span></label>
    </div>
    <div class="radix-option">
      <input type="checkbox" id="opt-remote" name="mobility"
             style="position:absolute;width:0px;height:0px;opacity:0;pointer-events:none;border:0;">
      <label for="opt-remote"><span class="label-text">Remote</span></label>
    </div>
  </div>`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface CheckboxFx {
  landings: Array<{ sel: string; value: string; route: string }>;
}

/** A page fake over a jsdom document encoding the MEASURED Radix anatomy:
 * the checkbox input is 0×0 (locator fill/pressSequentially throw on it —
 * the actionability behavior the ladder used to die on), while the LABEL is
 * clickable and toggles the input. The REAL shipped scripts run against the
 * jsdom document via the arg-kind dispatch. */
function makeCheckboxPage(html: string): { fx: CheckboxFx; page: Page; doc: Document } {
  const fx: CheckboxFx = { landings: [] };
  const dom = new JSDOM(`<html><body>${html}</body></html>`);
  const doc = dom.window.document;
  const runReal = (fn: (...args: never[]) => unknown, arg: unknown): unknown =>
    new Function(
      'document',
      'window',
      'HTMLInputElement',
      'HTMLTextAreaElement',
      'HTMLSelectElement',
      `"use strict"; const __arg = ${JSON.stringify(arg ?? null)}; return (${fn.toString()})(__arg);`
    )(doc, dom.window, dom.window.HTMLInputElement, dom.window.HTMLTextAreaElement, dom.window.HTMLSelectElement);
  const hidden = (el: Element | null): boolean => {
    if (!el) return false;
    const style = (el as HTMLElement).getAttribute?.('style') ?? '';
    return /width\s*:\s*0px|display\s*:\s*none/i.test(style);
  };
  const page: Partial<Page> = {
    url: () => 'https://jobs.example/apply',
    isClosed: () => false,
    waitForLoadState: (async () => {}) as never,
    waitForTimeout: (async () => {}) as never,
    frames: () => [],
    locator: ((sel: string) => {
      const el = doc.querySelector(sel) as HTMLInputElement | null;
      const isHiddenCheckbox = !!el && (el as HTMLInputElement).type === 'checkbox' && hidden(el);
      const api = {
        count: async () => (el ? 1 : 0),
        first: () => api,
        click: async () => {
          // A click on the hidden input never lands (the measured anatomy).
          if (isHiddenCheckbox) throw new Error('element is not visible');
          if (el) el.click();
        },
        fill: async () => {
          if (isHiddenCheckbox) throw new Error('element is not visible');
          if (el) (el as HTMLInputElement).value = '';
        },
        pressSequentially: async (v: string) => {
          if (isHiddenCheckbox) throw new Error('element is not visible');
          if (el) (el as HTMLInputElement).value = v;
        },
        type: async () => {},
        selectOption: async () => {},
        setInputFiles: async () => {},
        evaluate: async () => (el ? el.tagName.toLowerCase() : ''),
        evaluateAll: async () => [],
        getAttribute: async (n: string) => (el ? el.getAttribute(n) : null),
        allTextContents: async () => []
      };
      return api as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown, arg: unknown) => {
      const a = arg as { kind?: string; sel?: string; value?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') {
        const target = doc.querySelector(String(a.sel ?? ''));
        return { present: !!target, hidden: hidden(target) };
      }
      if (a && typeof a === 'object' && a.kind === 'checkboxClick') {
        const r = runReal(CHECKBOX_CLICK_SCRIPT as (...args: never[]) => unknown, a) as {
          clicked: boolean;
          checked: boolean;
        };
        fx.landings.push({ sel: String(a.sel), value: String(a.answer), route: 'checkboxClick' });
        return r;
      }
      if (a && typeof a === 'object' && a.kind === 'requiredEmpty') {
        return runReal(REQUIRED_EMPTY_SCRIPT as (...args: never[]) => unknown, a);
      }
      if (a && typeof a === 'object' && a.kind === 'managedSync') return false;
      if (a && typeof a === 'object' && a.kind === 'readback') {
        const el = doc.querySelector(String(a.sel ?? '')) as HTMLInputElement | null;
        return {
          found: !!el,
          value: el instanceof HTMLInputElement && el.type === 'checkbox' ? (el.checked ? 'on' : '') : (el?.value ?? ''),
          selectedLabel: null,
          ariaInvalid: false,
          valid: el instanceof HTMLInputElement ? el.checkValidity() : true,
          alertText: null,
          identity: el ? el.tagName.toLowerCase() : null,
          occludedBy: null
        };
      }
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('document.title')) return 'Apply — r7';
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  return { fx, page: page as Page, doc };
}

describe('canary r7 defect C — the checkbox fill ladder gains the label-match rung', () => {
  it('a 0×0 Radix consent checkbox lands through its LABEL and verifies checked', async () => {
    const { fx, page, doc } = makeCheckboxPage(CONSENT_HTML);
    const res = await fillOne(page, 'consent-cv', 'Yes');
    expect(res.ok, `the checkbox drive failed: ${res.reason ?? ''}`).toBe(true);
    const box = doc.getElementById('consent-cv') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.checkValidity()).toBe(true); // the r7 honest-refusal trigger, now satisfied
    expect(fx.landings.length).toBeGreaterThan(0);
  });

  it('a multi-checkbox group matches by OPTION label — only the answered box checks', async () => {
    const { page, doc } = makeCheckboxPage(GROUP_HTML);
    const res = await fillOne(page, 'opt-remote', 'Remote');
    expect(res.ok, res.reason).toBe(true);
    expect((doc.getElementById('opt-relocate') as HTMLInputElement).checked).toBe(false);
    expect((doc.getElementById('opt-remote') as HTMLInputElement).checked).toBe(true);
  });

  it('a non-matching answer on a group is an honest no-match', async () => {
    const { page } = makeCheckboxPage(GROUP_HTML);
    const res = await fillOne(page, 'opt-remote', 'Hybrid');
    expect(res.ok).toBe(false);
    expect(res.reason ?? '').toContain('no matching');
  });

  it('a negative answer unchecks a pre-checked box (the toggle is state-aware, not blind)', async () => {
    const html = CONSENT_HTML.replace('aria-checked="false"', 'aria-checked="true"');
    const { page, doc } = makeCheckboxPage(html);
    (doc.getElementById('consent-cv') as HTMLInputElement).checked = true;
    const res = await fillOne(page, 'consent-cv', 'No');
    expect(res.ok, res.reason).toBe(true);
    expect((doc.getElementById('consent-cv') as HTMLInputElement).checked).toBe(false);
  });
});

describe('canary r7 defect C — the required-coverage gate sees unchecked consents', () => {
  it('an unchecked required consent counts as EMPTY (value="on" no longer fools the gate)', () => {
    const { page } = makeCheckboxPage(CONSENT_HTML);
    return page
      .evaluate(REQUIRED_EMPTY_SCRIPT, { kind: 'requiredEmpty', ids: ['consent-cv'] })
      .then((empties) => {
        expect(empties).toEqual(['consent-cv']);
      });
  });

  it('a checked required consent is NOT empty', async () => {
    const { page, doc } = makeCheckboxPage(CONSENT_HTML);
    (doc.getElementById('consent-cv') as HTMLInputElement).checked = true;
    const empties = (await page.evaluate(REQUIRED_EMPTY_SCRIPT, {
      kind: 'requiredEmpty',
      ids: ['consent-cv']
    })) as string[];
    expect(empties).toEqual([]);
  });
});
