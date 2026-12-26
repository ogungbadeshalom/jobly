import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { resolveField, WORKDAY_FLOW, WORKDAY_AUTOMATION_MAP } from '../src/main/ats-resolver';
import { detectIframeSwitch } from '../src/main/apply-hop';
import { collectFields } from '../src/main/form-collect';

/**
 * Item 3 — Workday: a real data-automation-id selector map + the two-hop
 * flow ordering + breakage-class probes.
 *
 * The Phase-2 seam was a stub: WORKDAY_AUTOMATION_MAP existed but the
 * resolver looked it up against the NAME attribute — Workday's semantic ids
 * live in data-automation-id / data-metadata-id, which the scrape never
 * captured, so the map could never fire. The reference dictionary
 * (g-kolipak/workday-job-application-automation, MIT) pins the wizard flow
 * ordering (resume → job history → eligibility → demographics → personal
 * info → review/submit, a Next-per-page with load-state waits), the nested
 * textInput pattern ([data-metadata-id='textInput.jobHistoryCompany']
 * wrapping input[data-automation-id='textInputBox']), and the widget
 * recipes (role-option dropdowns with a nested div, plain file inputs).
 */

describe('#item3 workday map: data-automation-id drives the lookup', () => {
  it('an automation id resolves even when the name attribute is absent', () => {
    const r = resolveField({
      id: 'x',
      label: '',
      nameAttr: '',
      automationId: 'phone-number',
      ariaLabel: null,
      placeholder: null,
      type: 'text',
      options: []
    });
    expect(r).toEqual({ key: 'person.phone', confidence: 0.95, source: 'workday-map' });
  });

  it('the nested textInput pattern resolves via data-metadata-id (reference-verified)', () => {
    const r = resolveField({
      id: 'x',
      label: '',
      nameAttr: '',
      automationId: 'textInput.jobHistoryCompany',
      ariaLabel: null,
      placeholder: null,
      type: 'text',
      options: []
    });
    expect(r).toEqual({ key: 'experience.company', confidence: 0.95, source: 'workday-map' });
  });

  it('regression: a generic workday widget id is NOT treated as a semantic contract', () => {
    expect(WORKDAY_AUTOMATION_MAP.has('textInputBox')).toBe(false);
    expect(WORKDAY_AUTOMATION_MAP.has('textInput')).toBe(false);
  });

  it('regression: rule scoring still works without an automation id', () => {
    const r = resolveField({
      id: 'first_name',
      label: 'First Name',
      nameAttr: 'first_name',
      automationId: null,
      ariaLabel: null,
      placeholder: null,
      type: 'text',
      options: []
    });
    expect(r.key).toBe('person.first_name');
    expect(r.source).toBe('rule');
  });

  it('regression: honeypots still never resolve', () => {
    const r = resolveField({
      id: 'hp_1',
      label: 'leave this field blank',
      nameAttr: '',
      automationId: 'email',
      ariaLabel: null,
      placeholder: null,
      type: 'text',
      options: []
    });
    expect(r.key).toBeNull();
  });
});

describe('#item3 workday flow: the two-hop entry + wizard page ordering (reference contract)', () => {
  it('entry is the two-hop contract (Apply CTA, then Apply manually / wizard)', () => {
    expect(WORKDAY_FLOW.entry).toEqual(['apply-cta', 'apply-manually']);
  });

  it('pages are ordered per the reference flow, one Next-equivalent each', () => {
    expect(WORKDAY_FLOW.pages).toEqual([
      'resume-upload',
      'job-history',
      'eligibility',
      'demographics',
      'personal-info',
      'review-submit'
    ]);
  });

  it('each page ends in a Next-equivalent followed by a load-state wait; widget recipes documented', () => {
    expect(WORKDAY_FLOW.pageEndsWith).toBe('next-equivalent + load-state wait');
    expect(WORKDAY_FLOW.widgetRecipes.dropdown).toMatch(/role=option/i);
    expect(WORKDAY_FLOW.widgetRecipes.textInput).toMatch(/data-metadata-id/i);
    expect(WORKDAY_FLOW.widgetRecipes.fileUpload).toMatch(/input\[type="file"\]/i);
  });
});

describe('#item3 workday probes: iframe switching between hops', () => {
  it('a frame-count change is a switch', () => {
    expect(
      detectIframeSwitch({ count: 1, urls: ['about:blank'] }, { count: 2, urls: ['about:blank', 'https://wd'] })
    ).toBe(true);
  });
  it('a reordered/replaced frame url is a switch even at the same count', () => {
    expect(
      detectIframeSwitch({ count: 2, urls: ['https://a', 'https://b'] }, { count: 2, urls: ['https://a', 'https://c'] })
    ).toBe(true);
  });
  it('an unchanged frame set is not a switch', () => {
    expect(
      detectIframeSwitch({ count: 2, urls: ['https://a', 'https://b'] }, { count: 2, urls: ['https://a', 'https://b'] })
    ).toBe(false);
  });
});

describe('#item3 scrape: workday automation ids are captured', () => {
  it('a plain data-automation-id lands on the field', () => {
    const dom = new JSDOM(`
      <html><body><form>
        <label for="em">Email</label>
        <input id="em" type="email" data-automation-id="email">
        <input type="submit" value="Apply">
      </form></body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.fields.find((f) => f.id === 'em')?.automationId).toBe('email');
  });

  it('the nested textInput wrapper: the metadata id wins over the generic textInputBox', () => {
    const dom = new JSDOM(`
      <html><body><form>
        <div data-automation-id="textInput" data-metadata-id="textInput.jobHistoryCompany">
          <input type="text" data-automation-id="textInputBox">
        </div>
        <input type="submit" value="Next">
      </form></body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.fields.find((f) => f.type === 'text')?.automationId).toBe(
      'textInput.jobHistoryCompany'
    );
  });

  it('regression: fields without workday attributes carry automationId null', () => {
    const dom = new JSDOM(`
      <html><body><form>
        <input id="plain" name="plain" type="text">
        <input type="submit" value="Apply">
      </form></body></html>`);
    expect(collectFields(dom.window.document).fields[0].automationId).toBeNull();
  });
});
