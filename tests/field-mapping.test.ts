import { describe, it, expect } from 'vitest';
import {
  FormField,
  mapField,
  mapForm,
  greenhouseLabel
} from '../src/main/field-mapping';

/**
 * Field-mapping heuristics + Greenhouse field-name mapping (issue #17):
 * tested against an HTML-fixture-shaped field list (see greenhouseFixture()).
 * No live sites — the shapes mirror Greenhouse's structured application form.
 */

const PROFILE = {
  name: 'Ada Lovelace',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  phone: '+1 555 0100',
  location: 'London, UK',
  linkedin: 'https://linkedin.com/in/ada',
  github: 'https://github.com/ada',
  resumePath: 'C:/Users/ada/resume.pdf'
};

const noopLookup = () => null;

/** Fields as scraped from a Greenhouse job application page fixture. */
function greenhouseFixture(): FormField[] {
  return [
    { id: 'job_application[first_name]', label: 'First Name', nameAttr: 'job_application[first_name]', type: 'text', required: true },
    { id: 'job_application[last_name]', label: 'Last Name', nameAttr: 'job_application[last_name]', type: 'text', required: true },
    { id: 'job_application[email]', label: 'Email Address', nameAttr: 'job_application[email]', type: 'email', required: true },
    { id: 'job_application[phone]', label: 'Phone', nameAttr: 'job_application[phone]', type: 'tel', required: false },
    { id: 'job_application[location]', label: 'Location', nameAttr: 'job_application[location]', type: 'text', required: false },
    { id: 'job_application[linkedin_profile_url]', label: 'LinkedIn Profile', nameAttr: 'job_application[linkedin_profile_url]', type: 'url', required: false },
    { id: 'job_application[question_1648210400100]', label: 'How many years of Node.js experience do you have?', nameAttr: 'job_application[question_1648210400100]', type: 'text', required: true },
    { id: 'resume', label: 'Resume/CV', nameAttr: 'resume', type: 'file', required: true },
    { id: 'question_1648210500200', label: 'Why do you want to work at Acme?', nameAttr: '', type: 'textarea', required: true }
  ];
}

describe('mapField', () => {
  it('maps Greenhouse job_application[...] names to profile values', () => {
    const first = greenhouseFixture()[0];
    const m = mapField(first, PROFILE, noopLookup);
    expect(m.value).toBe('Ada');
    expect(m.source).toBe('profile');
  });

  it('maps email/phone/location/linkedin by name attribute', () => {
    const [f] = greenhouseFixture();
    expect(mapField(greenhouseFixture()[2], PROFILE, noopLookup).value).toBe('ada@example.com');
    expect(mapField(greenhouseFixture()[3], PROFILE, noopLookup).value).toBe('+1 555 0100');
    expect(mapField(greenhouseFixture()[4], PROFILE, noopLookup).value).toBe('London, UK');
    expect(mapField(greenhouseFixture()[5], PROFILE, noopLookup).value).toBe('https://linkedin.com/in/ada');
  });

  it('falls back to learned answers for custom questions (Node.js years)', () => {
    const q = greenhouseFixture()[6];
    const m = mapField(
      q,
      PROFILE,
      (question) => (question.includes('Node.js') ? '6' : null)
    );
    expect(m.value).toBe('6');
    expect(m.source).toBe('learned');
  });

  // Issue #33 features-9: answers saved under greenhouseLabel-derived text
  // must be found even when the scraped label is empty or differs.
  it('falls back to nameAttr-derived text when the label lookup misses', () => {
    const q = greenhouseFixture()[6];
    const m = mapField(
      { ...q, label: '' },
      PROFILE,
      (question) => (question === 'Question 1648210400100' ? '6' : null)
    );
    expect(m.value).toBe('6');
    expect(m.source).toBe('learned');
  });

  it('still tries the label first before the nameAttr fallback', () => {
    const q = greenhouseFixture()[6];
    const seen: string[] = [];
    mapField(q, PROFILE, (question) => {
      seen.push(question);
      return question === q.label ? '6' : null;
    });
    expect(seen[0]).toBe(q.label);
  });

  it('resolves the resume file field to the local resume path', () => {
    const m = mapField(greenhouseFixture()[7], PROFILE, noopLookup);
    expect(m.value).toBe('C:/Users/ada/resume.pdf');
  });

  // Issue #506: the C.Q store and the answer library are DIFFERENT sources —
  // the journal/review card must be able to say `store` vs `library`, so a
  // C.Q hit maps with its own source instead of the learned one.
  it('maps a C.Q hit with source cq (distinct from the answer library)', () => {
    const q = greenhouseFixture()[6];
    const m = mapField(
      q,
      PROFILE,
      noopLookup,
      (question) => (question.includes('Node.js') ? '7' : null)
    );
    expect(m.value).toBe('7');
    expect(m.source).toBe('cq');
  });
});

describe('mapForm', () => {
  it('maps what it can and reports the rest as unmapped questions', () => {
    const { mapped, unmapped } = mapForm(greenhouseFixture(), PROFILE, noopLookup);
    const byId = Object.fromEntries(mapped.map((m) => [m.field.id, m.value]));
    expect(byId['job_application[first_name]']).toBe('Ada');
    expect(byId['job_application[email]']).toBe('ada@example.com');
    expect(byId['resume']).toBe('C:/Users/ada/resume.pdf');
    // both custom questions have no profile field and no learned answer
    expect(unmapped.map((f) => f.id)).toEqual([
      'job_application[question_1648210400100]',
      'question_1648210500200'
    ]);
  });

  it('with a learned lookup, answered custom questions become filled', () => {
    const learned = (q: string) => (q.includes('Node.js') ? '6' : q.includes('work at Acme') ? 'Great team.' : null);
    const { mapped, unmapped } = mapForm(greenhouseFixture(), PROFILE, learned);
    expect(unmapped).toEqual([]);
    const why = mapped.find((m) => m.field.label.includes('work at Acme'));
    expect(why!.value).toBe('Great team.');
    expect(why!.source).toBe('learned');
  });
});

describe('greenhouseLabel', () => {
  it('turns job_application[...] names into human labels', () => {
    expect(greenhouseLabel(greenhouseFixture()[0])).toBe('First Name');
    expect(greenhouseLabel(greenhouseFixture()[4])).toBe('Location');
    expect(greenhouseLabel(greenhouseFixture()[5])).toBe('Linkedin Profile Url');
  });

  it('prefers the scraped label when present', () => {
    expect(greenhouseLabel(greenhouseFixture()[8])).toBe('Why do you want to work at Acme?');
  });
});
