import { describe, it, expect } from 'vitest';
import { applyRecipe, fingerprintAts } from '../src/main/ats-recipes';

/**
 * Playbook-coverage audit (docs/RESEARCH-ats-form-playbooks.md) — slice 1.
 *
 * The playbook documents a stable core field set per shared-engine ATS and
 * for Lever: name/email/phone/urls(+resume/cover letter, handled by the
 * dedicated flows). §12 move 2: "Per-ATS selector dictionaries as data, not
 * code" — one dictionary per shared engine (Recruitee/Workable/BambooHR/
 * Breezy), Lever's 7-field core. Until now only Greenhouse had a recipe; the
 * other engines fell to the LLM tier even for their documented cores.
 *
 * The recipes are DELIBERATELY conservative: they claim only the documented
 * core (anchored patterns on the engine's name convention and the core
 * labels), never custom questions, never the honeypot, never salary/EEO —
 * anything else falls through to the resolver/LLM tiers exactly as before.
 */

const FIELD = (id: string, nameAttr: string, label: string, type = 'text') => ({
  id,
  nameAttr,
  label,
  type
});

describe('playbook slice 1 — fingerprints recognize the shared-engine hosts', () => {
  it('fingerprints every documented host form', () => {
    expect(fingerprintAts('https://jobs.lever.co/acme/aa11bb22')).toBe('lever');
    expect(fingerprintAts('https://jobs.eu.lever.co/acme/aa11bb22')).toBe('lever');
    expect(fingerprintAts('https://apply.workable.com/acme/j/123/apply')).toBe('workable');
    expect(fingerprintAts('https://acme.recruitee.com/o/senior-dev')).toBe('recruitee');
    expect(fingerprintAts('https://acme.bamboohr.com/careers/88')).toBe('bamboohr');
    expect(fingerprintAts('https://cambridge-dental.breezy.hr/coord/apply')).toBe('breezy');
  });
});

describe('playbook slice 1 — Lever: the documented 7-field core claims deterministically', () => {
  it('claims the core fields by the hosted-form names and core labels', () => {
    const fields = [
      FIELD('name', 'name', 'Full Name'),
      FIELD('email', 'email', 'Email Address'),
      FIELD('phone', 'phone', 'Phone Number'),
      FIELD('linkedin', 'urls[linkedin]', 'LinkedIn Profile'),
      FIELD('website', 'urls[website]', 'Website')
    ];
    const claims = applyRecipe(fields, 'lever');
    expect(claims).toEqual({
      name: 'full_name',
      email: 'email',
      phone: 'phone',
      linkedin: 'linkedin',
      website: 'website'
    });
  });

  it('never claims custom questions, EEO, or salary', () => {
    const fields = [
      FIELD('q_1', 'cards[]', 'What is your notice period?'),
      FIELD('eeo', 'eeo[race]', 'Race/Ethnicity'),
      FIELD('salary', 'salary', 'Salary expectations')
    ];
    expect(applyRecipe(fields, 'lever')).toEqual({});
  });
});

describe('playbook slice 1 — Recruitee: the shared-engine dictionary', () => {
  it('claims the core by name and label; leaves custom questions alone', () => {
    const fields = [
      FIELD('name', 'name', 'Full name'),
      FIELD('email', 'email', 'Email address'),
      FIELD('phone', 'phone', 'Phone number'),
      FIELD('custom', 'custom_questions[1]', 'Describe your experience with X')
    ];
    const claims = applyRecipe(fields, 'recruitee');
    expect(claims).toEqual({ name: 'full_name', email: 'email', phone: 'phone' });
  });
});

describe('playbook slice 1 — Workable: the stable core dictionary', () => {
  it('claims the core including the Workable name convention', () => {
    const fields = [
      FIELD('firstname', 'firstname', 'First name'),
      FIELD('lastname', 'lastname', 'Last name'),
      FIELD('email', 'email', 'Email'),
      FIELD('phone', 'phone', 'Phone'),
      FIELD('linkedin', 'linkedin_url', 'LinkedIn profile')
    ];
    const claims = applyRecipe(fields, 'workable');
    expect(claims).toEqual({
      firstname: 'first_name',
      lastname: 'last_name',
      email: 'email',
      phone: 'phone',
      linkedin: 'linkedin'
    });
  });
});

describe('playbook slice 1 — BambooHR: the uniform dialog core', () => {
  it('claims the core by the camelCase and label forms', () => {
    const fields = [
      FIELD('firstName', 'firstName', 'First Name'),
      FIELD('lastName', 'lastName', 'Last Name'),
      FIELD('email', 'email', 'Email'),
      FIELD('phone', 'phone', 'Phone')
    ];
    const claims = applyRecipe(fields, 'bamboohr');
    expect(claims).toEqual({
      firstName: 'first_name',
      lastName: 'last_name',
      email: 'email',
      phone: 'phone'
    });
  });
});