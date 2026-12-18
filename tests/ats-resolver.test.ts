// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
  resolveField,
  CONFIDENCE_GATE,
  isHoneypot,
  WORKDAY_AUTOMATION_MAP
} from '../src/main/ats-resolver';

/**
 * Issue #158 Phase 1 — deterministic-first ATS fill layer.
 *
 * Weighted keyword scoring with guard-words and negatives (ported from the
 * job-filler resolver pattern, MIT), a 0.7 confidence gate (below → needs
 * review, NEVER guess), honeypot detection, and the Workday
 * data-automation-id map (Phase 2, from the Jobify workday selector map
 * pattern, MIT).
 *
 * Rules honored: deterministic (no vision/LLM in this layer), never fill
 * below the gate, honeypots never touched.
 */

describe('confidence gate (#158)', () => {
  it('gate is 0.7 (never guess below it)', () => {
    expect(CONFIDENCE_GATE).toBe(0.7);
  });

  it('exact unique label match → high confidence, resolves', () => {
    const r = resolveField({ id: 'f1', label: 'First name', nameAttr: 'first_name', ariaLabel: null, placeholder: null, type: 'text', options: [] });
    expect(r.key).toBe('person.first_name');
    expect(r.confidence).toBeGreaterThanOrEqual(CONFIDENCE_GATE);
  });

  it('ambiguous match below the gate → needs review, never guesses', () => {
    // "Name" alone is ambiguous-ish but matches full_name strongly; use a
    // genuinely ambiguous label: "Details"
    const r = resolveField({ id: 'f1', label: 'Additional details', nameAttr: 'extra', ariaLabel: null, placeholder: null, type: 'textarea', options: [] });
    expect(r.confidence).toBeLessThan(CONFIDENCE_GATE);
    expect(r.key).toBeNull();
  });

  it('guard-word: "Phone Extension" never resolves to phone', () => {
    const r = resolveField({ id: 'f1', label: 'Phone Extension', nameAttr: 'phone_ext', ariaLabel: null, placeholder: null, type: 'text', options: [] });
    expect(r.key).not.toBe('person.phone');
    expect(r.confidence).toBeLessThan(CONFIDENCE_GATE);
  });

  it('negative: "Referral Email" is not the candidate email', () => {
    const r = resolveField({ id: 'f1', label: 'Referral email', nameAttr: 'ref_email', ariaLabel: null, placeholder: null, type: 'text', options: [] });
    expect(r.key).not.toBe('person.email');
  });

  it('weights: label beats placeholder beats id', () => {
    const byLabel = resolveField({ id: 'f1', label: 'Email address', nameAttr: 'x1', ariaLabel: null, placeholder: null, type: 'email', options: [] });
    const byPlaceholder = resolveField({ id: 'f2', label: '', nameAttr: '', ariaLabel: null, placeholder: 'Email address', type: 'email', options: [] });
    expect(byLabel.confidence).toBeGreaterThanOrEqual(CONFIDENCE_GATE);
    expect(byPlaceholder.confidence).toBeGreaterThan(0);
    expect(byLabel.confidence).toBeGreaterThan(byPlaceholder.confidence);
  });

  it('option picking: work authorization select resolves by exact option text', () => {
    const r = resolveField({
      id: 'f1',
      label: 'Are you legally authorized to work in the United States?',
      nameAttr: 'work_auth',
      ariaLabel: null,
      placeholder: null,
      type: 'select',
      options: ['Yes', 'No']
    });
    expect(r.key).toBe('visa.work_auth');
    expect(r.confidence).toBeGreaterThanOrEqual(CONFIDENCE_GATE);
  });

  it('sponsorship question resolves to visa.need_sponsorship', () => {
    const r = resolveField({
      id: 'f1',
      label: 'Will you now or in the future require sponsorship for employment visa status?',
      nameAttr: 'sponsor',
      ariaLabel: null,
      placeholder: null,
      type: 'select',
      options: ['Yes', 'No']
    });
    expect(r.key).toBe('visa.need_sponsorship');
  });
});

describe('honeypot detection (#158)', () => {
  it('"leave this field blank" labels are honeypots', () => {
    expect(isHoneypot({ label: 'Leave this field blank', nameAttr: '', ariaLabel: null, placeholder: null, type: 'text', options: [] })).toBe(true);
    expect(isHoneypot({ label: '', nameAttr: 'hp_email', ariaLabel: null, placeholder: 'Leave blank', type: 'text', options: [] })).toBe(true);
  });

  it('normal fields are not honeypots', () => {
    expect(isHoneypot({ label: 'First name', nameAttr: 'fn', ariaLabel: null, placeholder: null, type: 'text', options: [] })).toBe(false);
  });
});

describe('Workday data-automation-id map (#158 phase 2)', () => {
  it('maps address/city/postal/phone selectors', () => {
    expect(WORKDAY_AUTOMATION_MAP.get('addressSection_addressLine1')).toBe('address.line1');
    expect(WORKDAY_AUTOMATION_MAP.get('addressSection_city')).toBe('address.city');
    expect(WORKDAY_AUTOMATION_MAP.get('addressSection_postalCode')).toBe('address.postal_code');
    expect(WORKDAY_AUTOMATION_MAP.get('phone-number')).toBe('person.phone');
    expect(WORKDAY_AUTOMATION_MAP.get('email')).toBe('person.email');
  });

  it('maps wizard pages (the page-by-page flow Jobly previously lacked)', () => {
    expect(WORKDAY_AUTOMATION_MAP.has('previousPage')).toBe(true);
    expect(WORKDAY_AUTOMATION_MAP.has('nextPage')).toBe(true);
    expect(WORKDAY_AUTOMATION_MAP.has('worker-role-wordmark') || WORKDAY_AUTOMATION_MAP.has('applyFlowStep')).toBe(true);
  });

  it('resolveField consults the Workday map via nameAttr', () => {
    const r = resolveField({ id: 'f1', label: '', nameAttr: 'addressSection_city', ariaLabel: null, placeholder: null, type: 'text', options: [] });
    expect(r.key).toBe('address.city');
    expect(r.confidence).toBeGreaterThanOrEqual(CONFIDENCE_GATE);
  });
});
