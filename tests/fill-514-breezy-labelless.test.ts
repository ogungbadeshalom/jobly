import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { collectFields } from '../src/main/form-collect';

/**
 * Issue #514 — the Breezy label-less scrape class (r510 link 7, Cambridge
 * Dental). All 9 section questions render their question text OUTSIDE the
 * <label for> chain — the scraper saw every section field with an empty
 * label, so no answer data could match and the draft pass answered NOT
 * ANSWERED for all 9 — even though the store held the work-auth answer.
 *
 * The fix: when a field has no label association, walk up to the question
 * wrapper — aria-label, aria-labelledby, a heading in the wrapper, a
 * preceding-sibling heading/text — and use that as the question text. The
 * honeypot stays unrecognized (no wrapper text of its own).
 */

const BREEZY_SECTION = `
<div id="application-form">
  <input type="file" name="resume" id="resume">
  <div class="page-section">
    <h3 class="section-title">Dental experience</h3>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q1">Have you ever worked in a dental office?</div>
      <select name="application[dental_office_experience]" id="application_dental_office_experience">
        <option value="">Select…</option><option>Yes</option><option>No</option>
      </select>
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q2">How many years of dental office experience?</div>
      <select name="application[years_dental_experience]" id="application_years_dental_experience">
        <option value="">Select…</option><option>0-1</option><option>2-4</option><option>5+</option>
      </select>
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q3">Dentrix software?</div>
      <select name="application[dentrix]" id="application_dentrix">
        <option value="">Select…</option><option>Yes</option><option>No</option>
      </select>
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q4">Background check?</div>
      <select name="application[background_check]" id="application_background_check">
        <option value="">Select…</option><option>Yes</option><option>No</option>
      </select>
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q5">Are you authorized to work in the United States?</div>
      <div class="radio-set">
        <label><input type="radio" name="application[us_work_auth]" id="us_auth_yes" value="yes" required> Yes</label>
        <label><input type="radio" name="application[us_work_auth]" id="us_auth_no" value="no" required> No</label>
      </div>
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q6">Do you speak Spanish?</div>
      <select name="application[spanish]" id="application_spanish">
        <option value="">Select…</option><option>Yes</option><option>No</option>
      </select>
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q7">Willing to travel?</div>
      <select name="application[travel]" id="application_travel">
        <option value="">Select…</option><option>Yes</option><option>No</option>
      </select>
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q8">What is your zip code?</div>
      <input type="text" name="application[zip]" id="application_zip">
    </div>
    <div class="page-section-field">
      <div class="page-section-field-title" id="q9">Salary expectations (hourly)</div>
      <input type="text" name="application[salary_expectations]" id="application_salary_expectations">
    </div>
  </div>
  <input type="text" name="hp_7f2b" id="hp_7f2b" tabindex="-1" autocomplete="off">
</div>`;

function collect(html: string) {
  const dom = new JSDOM(html);
  return collectFields(dom.window.document as unknown as Document);
}

describe('issue #514 — Breezy section questions resolve their question text outside the label-for chain', () => {
  it('attaches the wrapper question text to all 9 label-less section fields', () => {
    const res = collect(BREEZY_SECTION);
    expect(res.ok).toBe(true);
    const byId = new Map(res.fields.map((f) => [f.id, f]));
    const expected: Array<[string, string]> = [
      ['application[dental_office_experience]', 'Have you ever worked in a dental office?'],
      ['application[years_dental_experience]', 'How many years of dental office experience?'],
      ['application[dentrix]', 'Dentrix software?'],
      ['application[background_check]', 'Background check?'],
      ['application[spanish]', 'Do you speak Spanish?'],
      ['application[travel]', 'Willing to travel?'],
      ['application[zip]', 'What is your zip code?'],
      ['application[salary_expectations]', 'Salary expectations (hourly)']
    ];
    for (const [id, question] of expected) {
      expect(byId.get(id)?.label, `field ${id}`).toBe(question);
    }
  });

  it('the work-auth radio group resolves its question text and keeps its Yes/No options', () => {
    const res = collect(BREEZY_SECTION);
    const group = res.fields.find((f) => f.id === 'application[us_work_auth]');
    expect(group).toBeTruthy();
    expect(group?.label).toBe('Are you authorized to work in the United States?');
    expect(group?.options).toEqual(['Yes', 'No']);
    expect(group?.required).toBe(true);
  });

  it('the honeypot stays unrecognized — no wrapper text is invented for it', () => {
    const res = collect(BREEZY_SECTION);
    const honeypot = res.fields.find((f) => f.id === 'hp_7f2b' || f.nameAttr === 'hp_7f2b');
    expect(honeypot).toBeTruthy();
    expect(honeypot?.label).toBe('');
  });

  it('fields with a real label association keep it (the fallback never mislabels)', () => {
    const html = `
    <form>
      <label for="first_name">First Name</label>
      <input type="text" name="first_name" id="first_name">
      <div class="section">
        <h3>Unrelated section heading</h3>
        <input type="text" name="website" id="website" aria-label="Personal website URL">
      </div>
    </form>`;
    const res = collect(html);
    const byId = new Map(res.fields.map((f) => [f.id, f]));
    expect(byId.get('first_name')?.label).toBe('First Name');
    // aria-label wins over the wrapper heading — the closest signal first
    expect(byId.get('website')?.label).toBe('Personal website URL');
  });
});