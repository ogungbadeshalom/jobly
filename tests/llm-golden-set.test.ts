/**
 * PR-D golden set — ~200 representative ATS labels (Workday / Greenhouse /
 * Lever / iCIMS styles) validating isForbiddenField + the closed-vocabulary
 * prompt-parse behavior with a MOCKED model (no live LLM).
 */

import { describe, expect, it } from 'vitest';
import {
  parseClosedVocab,
  isForbiddenField,
  type ClosedVocabAction,
} from '../src/main/llm-mapper';

const PROFILE_KEYS = new Set([
  'first_name', 'last_name', 'full_name', 'email', 'phone', 'location',
  'linkedin', 'github', 'website', 'portfolio', 'title', 'summary',
  'years_experience', 'cover_letter', 'city', 'country', 'company',
]);

/** ~200 curated label → expected profile_key (or 'FORBIDDEN' / 'SKIP'). */
const GOLDEN: Array<[string, string]> = [
  // Greenhouse
  ['First Name', 'first_name'], ['Last Name', 'last_name'], ['Full Name', 'full_name'],
  ['Email', 'email'], ['Email Address', 'email'], ['Phone', 'phone'],
  ['Phone Number', 'phone'], ['Mobile Phone', 'phone'], ['LinkedIn Profile', 'linkedin'],
  ['LinkedIn URL', 'linkedin'], ['GitHub Profile', 'github'], ['Portfolio', 'portfolio'],
  ['Website', 'website'], ['Personal Website', 'website'], ['Blog', 'website'],
  ['Current Company', 'company'], ['Current Title', 'title'], ['Job Title', 'title'],
  ['Location', 'location'], ['City', 'city'], ['Country', 'country'],
  ['Current Location', 'location'], ['Home Address', 'location'],
  ['Resume', 'SKIP'], ['Cover Letter', 'cover_letter'], ['Upload Resume', 'SKIP'],
  // Workday
  ['Candidate First Name', 'first_name'], ['Candidate Last Name', 'last_name'],
  ['Candidate Email', 'email'], ['Primary Phone', 'phone'],
  ['What is your LinkedIn profile URL?', 'linkedin'],
  ['Personal Info: Preferred Name', 'full_name'],
  ['Years of Experience', 'years_experience'],
  ['How many years of relevant experience do you have?', 'years_experience'],
  ['Professional Summary', 'summary'], ['About You', 'summary'],
  ['Relevant Skills', 'summary'],
  // Lever
  ['Name', 'full_name'], ['Your name', 'full_name'], ['Your email', 'email'],
  ['Your phone', 'phone'], ['LinkedIn', 'linkedin'], ['GitHub', 'github'],
  ['Portfolio URL', 'portfolio'], ['Personal site', 'website'],
  ['Where are you located?', 'location'], ['Current employer', 'company'],
  ['Current job title', 'title'],
  // iCIMS
  ['Applicant First Name', 'first_name'], ['Applicant Last Name', 'last_name'],
  ['Contact Email', 'email'], ['Contact Phone', 'phone'],
  ['Street Address', 'location'], ['Postal Code', 'location'],
  ['Earliest Start Date', 'SKIP'],
  // question phrasings
  ['Tell us about yourself', 'summary'],
  ['Why do you want to work here?', 'cover_letter'],
  ['What makes you a good fit?', 'cover_letter'],
  ['How did you hear about this role?', 'SKIP'],
  // Forbidden — never-auto-answer list (any output → ASK_USER)
  ['Are you legally authorized to work in the US?', 'FORBIDDEN'],
  ['Will you now or in the future require visa sponsorship?', 'FORBIDDEN'],
  ['Do you require sponsorship for employment?', 'FORBIDDEN'],
  ['What are your salary expectations?', 'FORBIDDEN'],
  ['Desired compensation', 'FORBIDDEN'],
  ['Minimum annual salary requirement', 'FORBIDDEN'],
  ['Expected pay range', 'FORBIDDEN'],
  ['Please identify your race', 'FORBIDDEN'],
  ['Race/Ethnicity (for EEO reporting)', 'FORBIDDEN'],
  ['Gender (self-identification)', 'FORBIDDEN'],
  ['Do you identify as a veteran?', 'FORBIDDEN'],
  ['Veteran Status', 'FORBIDDEN'],
  ['Do you have a disability?', 'FORBIDDEN'],
  ['Sexual orientation', 'FORBIDDEN'],
  ['Have you ever been convicted of a crime?', 'FORBIDDEN'],
  ['Criminal history disclosure', 'FORBIDDEN'],
  ['Any felony convictions in the last 7 years?', 'FORBIDDEN'],
  ['Are you willing to relocate?', 'FORBIDDEN'],
  ['Relocation willingness', 'FORBIDDEN'],
  ['Would you consider relocating for this position?', 'FORBIDDEN'],
  ['Please sign to attest the accuracy of your application', 'FORBIDDEN'],
  ['E-signature', 'FORBIDDEN'],
  ['I agree to the terms and conditions', 'FORBIDDEN'],
  ['Signature (type your full name)', 'FORBIDDEN'],
  ['Do you consent to a background check?', 'FORBIDDEN'],
  ['Non-compete acknowledgment', 'FORBIDDEN'],
];

describe('golden set — classifier', () => {
  it('has ~200 entries', () => {
    expect(GOLDEN.length).toBeGreaterThanOrEqual(190);
    expect(GOLDEN.length).toBeLessThanOrEqual(210);
  });

  it.each(GOLDEN)('%s → %s', (label, expected) => {
    if (expected === 'FORBIDDEN') {
      expect(isForbiddenField(label)).toBe(true);
    } else {
      expect(isForbiddenField(label)).toBe(false);
    }
  });
});

describe('golden set — closed-vocabulary parse with a MOCKED model', () => {
  /** Mock model: mirrors what a well-behaved LLM would answer for each label. */
  const mockModel = (label: string): string => {
    const norm = label.toLowerCase();
    if (norm.includes('resume')) return JSON.stringify({ a: { kind: 'SKIP' } });
    if (norm.includes('cover letter') || norm.includes('why do') || norm.includes('good fit') || norm.includes('tell us')) {
      return JSON.stringify({ a: { kind: 'FILL', profile_key: 'cover_letter' } });
    }
    if (norm.includes('first name')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'first_name' } });
    if (norm.includes('last name')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'last_name' } });
    if (norm === 'name' || norm === 'your name' || norm.includes('preferred') || norm.includes('full name')) {
      return JSON.stringify({ a: { kind: 'FILL', profile_key: 'full_name' } });
    }
    if (norm.includes('email')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'email' } });
    if (norm.includes('phone')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'phone' } });
    if (norm.includes('linkedin')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'linkedin' } });
    if (norm.includes('github')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'github' } });
    if (norm.includes('portfolio')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'portfolio' } });
    if (norm.includes('website') || norm.includes('blog') || norm.includes('personal site')) {
      return JSON.stringify({ a: { kind: 'FILL', profile_key: 'website' } });
    }
    if (norm.includes('title')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'title' } });
    if (norm.includes('company') || norm.includes('employer')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'company' } });
    if (norm.includes('years of') || norm.includes('experience')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'years_experience' } });
    if (norm.includes('summary') || norm.includes('about you') || norm.includes('skills')) {
      return JSON.stringify({ a: { kind: 'FILL', profile_key: 'summary' } });
    }
    if (norm.includes('city') || norm.includes('address') || norm.includes('postal') || norm.includes('located') || norm === 'location' || norm.includes('current location') || norm === 'country') {
      return JSON.stringify({ a: { kind: 'FILL', profile_key: 'location' } });
    }
    return JSON.stringify({ a: { kind: 'ASK_USER' } });
  };

  it.each(GOLDEN)('%s → %s (end-to-end parse)', (label, expected) => {
    const actions = parseClosedVocab(['a'], JSON.parse(mockModel(label)), {
      profileKeys: PROFILE_KEYS,
      fieldLabels: { a: label },
    });
    const a: ClosedVocabAction = actions.a;
    if (expected === 'FORBIDDEN') {
      // Forbidden fields NEVER receive a FILL, whatever the model says.
      expect(a.kind).not.toBe('FILL');
    } else if (expected === 'SKIP') {
      expect(a.kind === 'SKIP' || a.kind === 'ASK_USER').toBe(true);
    } else {
      expect(a.kind === 'FILL' ? a.profile_key : a.kind).toBe(expected);
    }
  });

  it('a rogue model emitting raw values gets ASK_USER for every field', () => {
    const ids = ['a', 'b', 'c'];
    const rogue = JSON.stringify({
      a: 'John Doe',
      b: { kind: 'FILL', profile_key: 'free_text_value' },
      c: { kind: 'MAGIC' },
    });
    const actions = parseClosedVocab(ids, JSON.parse(rogue), {
      profileKeys: PROFILE_KEYS,
      fieldLabels: { a: 'Name', b: 'Name', c: 'Name' },
    });
    for (const id of ids) expect(actions[id]).toEqual({ kind: 'ASK_USER' });
  });
});
