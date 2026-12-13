import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { collectFields } from '../src/main/form-collect';

/**
 * Issue #109 — formless scraping. Workday's real apply form is ~20 bare
 * React inputs with NO <form> element. scrapeFields hard-requires
 * `document.querySelector('form')` and fails with "no form found on page"
 * even when the page is full of fillable controls. The in-page collector
 * must gather input/textarea/select from the document (or any child frame)
 * without requiring the form wrapper.
 */

/**
 * The in-page evaluator lives in src/main/form-collect.ts so tests run it
 * against real DOM documents (jsdom). Production calls it inside
 * page.evaluate; tests call it directly.
 */

describe('issue #123 — OTP-attribute capture in the scrape layer', () => {
  it('collects placeholder, aria-label, inputmode and maxlength for OTP detection', () => {
    const dom = new JSDOM(
      `<html><body>
        <input name="vcode" type="text" placeholder="Enter code" aria-label="Verification code"
               inputmode="numeric" maxlength="6">
        <input name="name" type="text">
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields[0].placeholder).toBe('Enter code');
    expect(r.fields[0].ariaLabel).toBe('Verification code');
    expect(r.fields[0].inputMode).toBe('numeric');
    expect(r.fields[0].maxLength).toBe('6');
    // absent attributes are undefined, not empty strings that fake a match
    expect(r.fields[1].placeholder).toBeUndefined();
    expect(r.fields[1].inputMode).toBeUndefined();
  });
});

describe('issue #109 — formless scraping (bare inputs, no <form>)', () => {
  it('collects bare inputs with no <form> element (Workday-style React UI)', () => {
    const dom = new JSDOM(
      `<html><body>
        <div data-automation-id="form">
          <input data-automation-id="email" type="email" aria-required="true">
          <input data-automation-id="name">
          <textarea data-automation-id="cover"></textarea>
          <select><option value="">—</option><option>Full time</option></select>
        </div>
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    expect(r.fields.length).toBe(4);
    expect(r.fields[0].type).toBe('email');
    expect(r.fields[0].required).toBe(true);
    expect(r.fields[2].type).toBe('textarea');
    expect(r.fields[3].type).toBe('select');
    expect(r.fields[3].options).toContain('Full time');
  });

  it('excludes hidden/submit/button controls from a formless page', () => {
    const dom = new JSDOM(
      `<html><body>
        <input type="hidden" name="csrf" value="x">
        <input type="submit" value="Go">
        <input type="button" value="Cancel">
        <input name="real" type="text">
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields.length).toBe(1);
    expect(r.fields[0].nameAttr).toBe('real');
  });

  it('still prefers the <form> when one exists (regression: Greenhouse/iCIMS path)', () => {
    const dom = new JSDOM(
      `<html><body>
        <input name="stray">
        <form id="app"><input name="email" type="email"></form>
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields.length).toBe(1);
    expect(r.fields[0].nameAttr).toBe('email');
  });

  it('reads a visible label near a bare input', () => {
    const dom = new JSDOM(
      `<html><body>
        <div><label for="w1">Work email</label><input id="w1"></div>
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields[0].label).toBe('Work email');
  });

  it('excludes consent/cookie-widget controls (OneTrust) from a formless page', () => {
    const dom = new JSDOM(
      `<html><body>
        <input id="ot-group-id-C0003" type="checkbox">
        <input name="ot-allow-all" type="checkbox">
        <input name="real" type="text">
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields.length).toBe(1);
    expect(r.fields[0].nameAttr).toBe('real');
  });

  it('returns ok:false only when there are truly no fillable controls anywhere', () => {
    const dom = new JSDOM('<html><body><p>No form here at all.</p></body></html>');
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(false);
  });
});
