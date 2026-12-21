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
  // --- expansion to ~200 (design doc §PR-D: "~200 curated cases in CI") ---
  // Greenhouse variants
  ['First Name (Required)', 'first_name'], ['Last Name (Required)', 'last_name'],
  ['Your Full Name', 'full_name'], ['Contact Email Address', 'email'],
  ['Best Phone Number', 'phone'], ['Mobile Phone Number', 'phone'],
  ['LinkedIn Profile URL', 'linkedin'], ['GitHub URL', 'github'],
  ['Portfolio Link', 'portfolio'], ['Personal Website URL', 'website'],
  ['Current Employer', 'company'], ['Most Recent Job Title', 'title'],
  ['Where are you currently located?', 'location'], ['City of Residence', 'city'],
  ['Country of Residence', 'country'], ['Upload Your Resume', 'SKIP'],
  ['Attach Cover Letter', 'cover_letter'],
  // Workday variants
  ['Workday First Name', 'first_name'], ['Workday Last Name', 'last_name'],
  ['Candidate Contact Phone', 'phone'], ['Candidate Email Address', 'email'],
  ['Preferred Full Name', 'full_name'], ['Personal Info: Current City', 'city'],
  ['Personal Info: Country', 'country'],
  ['How many years of experience do you have?', 'years_experience'],
  ['Professional Summary / Bio', 'summary'], ['Tell Us About Your Skills', 'summary'],
  ['Key Skills', 'summary'], ['About Me', 'summary'],
  ['Resume / CV Upload', 'SKIP'], ['Cover Letter (Optional)', 'cover_letter'],
  // Lever variants
  ['Full name', 'full_name'], ['Email address', 'email'], ['Phone number', 'phone'],
  ['Your LinkedIn profile', 'linkedin'], ['GitHub profile', 'github'],
  ['Portfolio website', 'portfolio'], ['What city are you in?', 'city'],
  ['What country are you in?', 'country'], ['Current company name', 'company'],
  ['Current role / title', 'title'], ['Where did you hear about us?', 'SKIP'],
  ['Why do you want this role?', 'cover_letter'],
  // iCIMS variants
  ['Applicant Email', 'email'], ['Applicant Phone', 'phone'],
  ['Applicant Full Name', 'full_name'], ['Contact Information: City', 'city'],
  ['Mailing Address', 'location'], ['Zip Code', 'location'],
  ['Professional Profile Summary', 'summary'], ['Years of Relevant Experience', 'years_experience'],
  ['Upload CV', 'SKIP'],
  // question phrasings
  ['Describe yourself', 'summary'], ['What motivates you?', 'cover_letter'],
  ['Give us a background summary', 'summary'],
  ['Anything else you would like us to know?', 'SKIP'],
  ['How did you find this job?', 'SKIP'],
  // forbidden — extra variants
  ['Are you 18 years or older AND authorized to work?', 'FORBIDDEN'],
  ['Do you have the legal right to work in this country?', 'FORBIDDEN'],
  ['Sponsorship needs', 'FORBIDDEN'],
  ['Target salary range', 'FORBIDDEN'],
  ['Current compensation', 'FORBIDDEN'],
  ['Pay expectations', 'FORBIDDEN'],
  ['Hourly wage requirement', 'FORBIDDEN'],
  ['Ethnicity / Race (EEO)', 'FORBIDDEN'],
  ['Gender identification', 'FORBIDDEN'],
  ['Protected veteran', 'FORBIDDEN'],
  ['Do you have a mental or physical disability?', 'FORBIDDEN'],
  ['Sexual orientation (optional)', 'FORBIDDEN'],
  ['Arrests and convictions', 'FORBIDDEN'],
  ['Any pending criminal charges?', 'FORBIDDEN'],
  ['Have you ever been arrested?', 'FORBIDDEN'],
  ['Are you open to relocation?', 'FORBIDDEN'],
  ['Relocation preference', 'FORBIDDEN'],
  ['Willing to move for this role?', 'FORBIDDEN'],
  ['Digital signature', 'FORBIDDEN'],
  ['Type your name to e-sign', 'FORBIDDEN'],
  ['By checking this box you agree to the terms and conditions', 'FORBIDDEN'],
  ['Please attest that all information is accurate', 'FORBIDDEN'],
  ['Non-disclosure agreement acceptance', 'FORBIDDEN'],
  ['Consent to background check', 'FORBIDDEN'],
  // --- second expansion pass (Workday / iCIMS long-tail labels) ---
  ['Candidate First Name (Legal)', 'first_name'], ['Candidate Last Name (Legal)', 'last_name'],
  ['Contact Info: Email', 'email'], ['Contact Info: Phone', 'phone'],
  ['Contact Info: City', 'city'], ['Contact Info: Country', 'country'],
  ['Home City', 'city'], ['Home Country', 'country'],
  ['What is your email address?', 'email'], ['What is your phone number?', 'phone'],
  ['Link to your LinkedIn', 'linkedin'], ['Link to your GitHub', 'github'],
  ['Online portfolio', 'portfolio'], ['Your website or blog', 'website'],
  ['Current position title', 'title'], ['Current company you work for', 'company'],
  ['Total years of professional experience', 'years_experience'],
  ['Give us a short professional summary', 'summary'],
  ['Paste your cover letter here', 'cover_letter'],
  ['Resume attachment', 'SKIP'], ['Portfolio attachment', 'portfolio'],
  ['Earliest available start date', 'SKIP'],
  ['Referral source', 'SKIP'],
  ['Referred by (optional)', 'SKIP'],
  ['Are you authorized to work in the United States?', 'FORBIDDEN'],
  ['Do you require sponsorship now or in the future?', 'FORBIDDEN'],
  ['Minimum salary expectation', 'FORBIDDEN'],
  ['Compensation expectations (annual)', 'FORBIDDEN'],
  ['Do you identify as Hispanic/Latino?', 'FORBIDDEN'],
  ['Veteran discharge status', 'FORBIDDEN'],
  ['Disability status (voluntary self-identification)', 'FORBIDDEN'],
  ['Have you been convicted of a felony in the last 7 years?', 'FORBIDDEN'],
  ['Signature of applicant', 'FORBIDDEN'],
  ['Electronic signature agreement', 'FORBIDDEN'],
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
    if (norm.includes('cover letter') || norm.includes('why do') || norm.includes('good fit') || norm.includes('motivat')) {
      return JSON.stringify({ a: { kind: 'FILL', profile_key: 'cover_letter' } });
    }
    if (norm.includes('first name')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'first_name' } });
    if (norm.includes('last name')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'last_name' } });
    if (norm === 'name' || norm === 'your name' || norm.includes('preferred') || norm.includes('full name') || norm === 'personal info: preferred name') {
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
    if (norm === 'tell us about yourself' || norm.includes('summary') || norm.includes('about you') || norm.includes('about me') || norm.includes('describe yourself') || norm.includes('skills') || norm.includes('background')) {
      return JSON.stringify({ a: { kind: 'FILL', profile_key: 'summary' } });
    }
    if (norm.includes('city')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'city' } });
    if (norm.includes('country')) return JSON.stringify({ a: { kind: 'FILL', profile_key: 'country' } });
    if (norm.includes('address') || norm.includes('postal') || norm.includes('zip') || norm.includes('located') || norm.includes('location')) {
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
