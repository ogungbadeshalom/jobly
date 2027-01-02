import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { collectFields } from '../src/main/form-collect';

/**
 * Canary r40 (the owner-escalated radio round): the Ashby radio groups carry
 * NO required signal in the DOM — no `required` attribute, no aria-required,
 * no required class on the question label. Their requirement lives only in
 * the Ashby's own JS validation ("Missing entry for required field: How would
 * you rate your English Level?" — the measured live refusal). The scrape's
 * requiredIds therefore missed every radio group: the fills never drove the
 * unmapped radios, the required-empty gate passed them, and the captcha-skip
 * fired before any human saw the form (the owner watched the radios stay
 * untouched).
 *
 * THE FIX under test: a radio GROUP (N≥2 radios sharing one name, with a
 * question label) is REQUIRED by inference — the single-choice screening
 * groups are de-facto mandatory on every measured Ashby form. An explicit
 * signal still wins where present (the group.some(required/aria-required)
 * OR the question label's required class), and a radio group with NO
 * question label (the orphan group) does not infer required (nothing
 * identifies it as a screening question).
 */

const RADIO_GROUP_HTML = `
  <form>
    <div class="fieldEntry">
      <label>How would you rate your English Level?</label>
      <div class="radix-option">
        <input type="radio" id="eng-opt-1" name="d9c8e7b3-radio-group" value="on">
        <label for="eng-opt-1">Native-level fluency</label>
      </div>
      <div class="radix-option">
        <input type="radio" id="eng-opt-2" name="d9c8e7b3-radio-group" value="on">
        <label for="eng-opt-2">Full professional fluency</label>
      </div>
      <div class="radix-option">
        <input type="radio" id="eng-opt-3" name="d9c8e7b3-radio-group" value="on">
        <label for="eng-opt-3">Limited working proficiency</label>
      </div>
    </div>
  </form>`;

const RADIO_GROUP_REQUIRED_LABEL_HTML = `
  <form>
    <div class="fieldEntry">
      <label class="_required_x1f3">Do you have the right to work?</label>
      <div class="radix-option">
        <input type="radio" id="rtw-1" name="rtw-group" value="on">
        <label for="rtw-1">Yes</label>
      </div>
      <div class="radix-option">
        <input type="radio" id="rtw-2" name="rtw-group" value="on">
        <label for="rtw-2">No</label>
      </div>
    </div>
  </form>`;

const RADIO_GROUP_NO_QUESTION_HTML = `
  <form>
    <input type="radio" id="anon-1" name="anon-group" value="on">
    <label for="anon-1">Option A</label>
    <input type="radio" id="anon-2" name="anon-group" value="on">
    <label for="anon-2">Option B</label>
  </form>`;

const RADIO_GROUP_WITH_ATTR_HTML = `
  <form>
    <div class="fieldEntry">
      <label>Preferred shift?</label>
      <div class="radix-option">
        <input type="radio" id="shift-1" name="shift-group" value="on" required>
        <label for="shift-1">Day</label>
      </div>
      <div class="radix-option">
        <input type="radio" id="shift-2" name="shift-group" value="on">
        <label for="shift-2">Night</label>
      </div>
    </div>
  </form>`;

const collect = (html: string) => {
  const dom = new JSDOM(`<html><body>${html}</body></html>`);
  return collectFields(dom.window.document).fields;
};

describe('canary r40 — the radio groups infer required (the Ashby JS-validated screening groups)', () => {
  it('a radio group with no DOM required signal is REQUIRED by inference', () => {
    const fields = collect(RADIO_GROUP_HTML);
    const eng = fields.find((f) => f.id === 'd9c8e7b3-radio-group');
    expect(eng).toBeTruthy();
    expect(eng?.label).toContain('English Level');
    expect(eng?.required, 'the screening radio group infers required').toBe(true);
  });

  it('an explicit required signal still wins (the label class path unchanged)', () => {
    const fields = collect(RADIO_GROUP_REQUIRED_LABEL_HTML);
    const rtw = fields.find((f) => f.id === 'rtw-group');
    expect(rtw).toBeTruthy();
    expect(rtw?.label).toContain('right to work');
    expect(rtw?.required).toBe(true);
  });

  it('a radio group with no question label does NOT infer required', () => {
    const fields = collect(RADIO_GROUP_NO_QUESTION_HTML);
    const anon = fields.find((f) => f.id === 'anon-group');
    expect(anon).toBeTruthy();
    expect(anon?.required, 'the orphan group: nothing identifies it as a screening question').toBe(false);
  });

  it('a group with the explicit required attribute infers the same (the attribute path agrees)', () => {
    const fields = collect(RADIO_GROUP_WITH_ATTR_HTML);
    const shift = fields.find((f) => f.id === 'shift-group');
    expect(shift).toBeTruthy();
    expect(shift?.label).toContain('Preferred shift');
    expect(shift?.required).toBe(true);
  });
});
