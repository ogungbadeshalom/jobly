import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { collectFields } from '../src/main/form-collect';
import { captureReviewScreenshot } from '../src/main/apply-agent';

/**
 * Issue #432 (e2e-qa r16, HIGH): the review gate rendered unanswered questions
 * as "field 4" / "Yes" / "No" / "Doesn't apply" — internal generated ids and
 * ANSWER OPTION VALUES, not question text. Root cause (live Ashby DOM,
 * jobs.ashbyhq.com/tebi + /joko application forms):
 *  - Ashby radio screening questions render as N radios sharing one name;
 *    each option label (`<label for="<radio-id>">Yes</label>`) became its own
 *    "question" via the closest('label') rule.
 *  - Ashby's location widget is a nameless, idless combobox input; the
 *    question text sits in an orphan `<label for="<question-uuid>">` (no
 *    element carries that id), so the scrape fell back to id "field_N".
 *
 * The scrape must collapse a radio group to ONE field whose label is the
 * QUESTION text with the option values on the choices, and must derive the
 * question label (label/aria/legend) for nameless widgets. The review
 * screenshot must survive a failed PNG capture (r16: .apply-screenshot empty).
 */

const FORM_UUID = '3d21d97c-96c0-497d-9607-aa7ba6be37f0';
const QUESTION_UUID = '5f9eb52b-3439-4e1a-8bb8-d93ac8db4a88';
const LOCATION_UUID = '8187262b-5430-4273-81f0-8f78214e8cd8';

/** Ashby radio-group structure, transcribed from the live Joko form DOM.
 * Each question carries its OWN uuid (real forms never share one). */
function ashbyRadioGroupHtml(
  question: string,
  options: string[],
  questionUuid: string = QUESTION_UUID
): string {
  return `
    <div class="_section_ ashby-application-form-section-container">
      <fieldset class="_fieldEntry_ ashby-application-form-input-">
        <label for="${questionUuid}" class="ashby-a">${question}</label>
        ${options
          .map(
            (opt, i) => `
        <div class="_option_ ashby-application-form-input-radio-group-option">
          <span class="_container_">
            <input type="radio" id="${FORM_UUID}_${questionUuid}-labeled-radio-${i}"
                   name="${FORM_UUID}_${questionUuid}"
                   class="ashby-application-form-input-radio-group-option-radio">
          </span>
          <label for="${FORM_UUID}_${questionUuid}-labeled-radio-${i}">${opt}</label>
        </div>`
          )
          .join('')}
      </fieldset>
    </div>`;
}

describe('issue #432 — Ashby radio groups collapse to one question', () => {
  it('one field per radio group: question text as label, option values on the choices', () => {
    const dom = new JSDOM(
      `<html><body>${ashbyRadioGroupHtml('Do you have the legal right to work in Netherlands?', [
        'Yes',
        'No',
        "Doesn't apply"
      ])}</body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.ok).toBe(true);
    // ONE field, not three option-"questions"
    expect(r.fields).toHaveLength(1);
    const f = r.fields[0];
    // the resolvable handle is the shared radio group name
    expect(f.id).toBe(`${FORM_UUID}_${QUESTION_UUID}`);
    expect(f.nameAttr).toBe(`${FORM_UUID}_${QUESTION_UUID}`);
    // the QUESTION text, never the option values
    expect(f.label).toBe('Do you have the legal right to work in Netherlands?');
    // option values belong on the choices
    expect(f.options).toEqual(['Yes', 'No', "Doesn't apply"]);
  });

  it('two Ashby radio groups yield two distinct question fields (no cross-group bleed)', () => {
    const dom = new JSDOM(
      `<html><body>
        ${ashbyRadioGroupHtml('Right to work?', ['Yes', 'No'], '11111111-1111-4111-8111-111111111111')}
        ${ashbyRadioGroupHtml('Planning to relocate?', ['Yes', 'No', "Doesn't apply"], '22222222-2222-4222-8222-222222222222')}
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields).toHaveLength(2);
    expect(r.fields[0].label).toBe('Right to work?');
    expect(r.fields[0].options).toEqual(['Yes', 'No']);
    expect(r.fields[1].label).toBe('Planning to relocate?');
    expect(r.fields[1].options).toEqual(['Yes', 'No', "Doesn't apply"]);
  });

  it('a generic fieldset+legend radio group takes the legend text', () => {
    const dom = new JSDOM(
      `<html><body>
        <fieldset>
          <legend>Availability</legend>
          <label><input type="radio" name="avail" value="full">Full time</label>
          <label><input type="radio" name="avail" value="part">Part time</label>
        </fieldset>
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields).toHaveLength(1);
    expect(r.fields[0].id).toBe('avail');
    expect(r.fields[0].label).toBe('Availability');
    expect(r.fields[0].options).toEqual(['Full time', 'Part time']);
  });
});

describe('issue #432 — nameless Ashby widgets take the question label + handle', () => {
  it('the location combobox (no name, no id) gets the orphan label-for uuid as id and the question text as label', () => {
    const dom = new JSDOM(
      `<html><body>
        <div class="_fieldEntry_ ashby-application-form-field-entry">
          <label for="${LOCATION_UUID}" class="ashby-a">Where are you based?</label>
          <div class="_inputContainer_">
            <input role="combobox" class="_input_ ashby-application-form-input-autocomplete"
                   placeholder="Start typing...">
          </div>
        </div>
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields).toHaveLength(1);
    const f = r.fields[0];
    // stable handle: the question uuid the label points at
    expect(f.id).toBe(LOCATION_UUID);
    // the QUESTION text, never "field 4"
    expect(f.label).toBe('Where are you based?');
  });

  it('aria-label answers the question text when no label element exists', () => {
    const dom = new JSDOM(
      `<html><body>
        <input name="w1" aria-label="What is your notice period?">
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields[0].label).toBe('What is your notice period?');
  });
});

describe('issue #432 — labeled-field regressions', () => {
  it('a label[for]-associated control keeps its label and id (Greenhouse path)', () => {
    const dom = new JSDOM(
      `<html><body>
        <label for="email">Email Address</label>
        <input id="email" name="email" type="email">
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields).toHaveLength(1);
    expect(r.fields[0].id).toBe('email');
    expect(r.fields[0].label).toBe('Email Address');
  });

  it('a control wrapped in a label keeps the wrapping label text', () => {
    const dom = new JSDOM(
      `<html><body>
        <label>Full Name<input name="fullname" type="text"></label>
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields[0].id).toBe('fullname');
    expect(r.fields[0].label).toBe('Full Name');
  });

  it('a bare control with no label anywhere still falls back to the generated field id', () => {
    const dom = new JSDOM(`<html><body><input type="text"></body></html>`);
    const r = collectFields(dom.window.document);
    expect(r.fields[0].id).toBe('field_0');
  });

  it('non-radio pages keep their exact field count (nothing collapses)', () => {
    const dom = new JSDOM(
      `<html><body>
        <input name="_systemfield_name" type="text">
        <input name="_systemfield_email" type="email">
        <textarea name="69fc95e0-d1ae-4a62-952f-7b506e604262"></textarea>
      </body></html>`
    );
    const r = collectFields(dom.window.document);
    expect(r.fields).toHaveLength(3);
  });
});

describe('issue #432 — review screenshot survives a failed PNG capture', () => {
  it('falls back to JPEG when the PNG capture throws', async () => {
    const page = {
      screenshot: async (opts?: { type?: 'png' | 'jpeg' }) => {
        if ((opts?.type ?? 'png') === 'png') throw new Error('unable to capture screenshot');
        return Buffer.from('jpeg-bytes');
      }
    };
    const shot = await captureReviewScreenshot(page as never);
    expect(shot).toBe(`data:image/jpeg;base64,${Buffer.from('jpeg-bytes').toString('base64')}`);
  });

  it('returns the PNG data URL on the happy path', async () => {
    const page = {
      screenshot: async () => Buffer.from('png-bytes')
    };
    const shot = await captureReviewScreenshot(page as never);
    expect(shot).toBe(`data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`);
  });

  it('returns null when every capture fails (review renders fields-only, never throws)', async () => {
    const page = {
      screenshot: async () => {
        throw new Error('target closed');
      }
    };
    const shot = await captureReviewScreenshot(page as never);
    expect(shot).toBeNull();
  });
});
