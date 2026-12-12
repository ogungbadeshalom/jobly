import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { collectFormControls } from '../src/main/form-readiness';

/**
 * Live iCIMS verification (issue #104 follow-up): the application form on
 * real iCIMS pages renders inside #icims_content_iframe, not the main
 * document. An evaluator that only reads the top-level document finds at
 * best a job-SEARCH form (keyword/location inputs) and at worst nothing.
 * collectFormControls must consider the main document AND same-origin
 * iframes, preferring the form with the most fillable controls.
 */
describe('issue #104 — iframe-aware form collection', () => {
  it('finds zero controls on a document without forms', () => {
    const dom = new JSDOM('<html><body></body></html>');
    expect(collectFormControls(dom.window.document)).toEqual({ form: false, fields: 0 });
  });

  it('finds a main-document form', () => {
    const dom = new JSDOM(
      '<html><body><form><input name="email" type="email"><input name="name"></form></body></html>'
    );
    const r = collectFormControls(dom.window.document);
    expect(r.form).toBe(true);
    expect(r.fields).toBe(2);
  });

  it('finds the form inside a same-origin iframe (iCIMS #icims_content_iframe)', () => {
    const dom = new JSDOM(
      '<html><body><iframe id="icims_content_iframe"></iframe></body></html>'
    );
    const iframe = dom.window.document.querySelector('iframe')!;
    const inner = `
      <html><body><form id="enterEmailForm" class="iCIMS_SignIn">
        <input name="css_loginName" id="email" type="email">
      </form></body></html>`;
    // jsdom exposes contentDocument for a same-origin (about:blank) iframe
    iframe.contentDocument!.open();
    iframe.contentDocument!.write(inner);
    iframe.contentDocument!.close();
    const r = collectFormControls(dom.window.document);
    expect(r.form).toBe(true);
    expect(r.fields).toBe(1);
  });

  it('prefers the iframe form over the sparse main-document search form', () => {
    const dom = new JSDOM(
      '<html><body><form class="jobSearch"><input id="keyword-search"><input id="location-search"></form>' +
        '<iframe id="icims_content_iframe"></iframe></body></html>'
    );
    const iframe = dom.window.document.querySelector('iframe')!;
    iframe.contentDocument!.open();
    iframe.contentDocument!.write(
      '<html><body><form id="appForm"><input name="a"><input name="b"><input name="c"></form></body></html>'
    );
    iframe.contentDocument!.close();
    const r = collectFormControls(dom.window.document);
    expect(r.form).toBe(true);
    expect(r.fields).toBe(3);
  });
});
