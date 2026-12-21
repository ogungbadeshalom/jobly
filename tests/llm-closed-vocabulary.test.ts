/**
 * PR-D — LLM layer closed vocabulary (docs/control-plane-safety-design.md §PR-D).
 *
 * a. Mapper returns ONLY {field_id → profile_key | ASK_USER | SKIP}; any other
 *    output resolves ASK_USER (fail-safe).
 * b. isForbiddenField: never-auto-answer list → ALWAYS ASK_USER even with a
 *    warm cache; source is only explicit user-confirmed profile fields.
 * c. Cache key = (ats, normalized_label, input_type, options_hash,
 *    section_heading); promotion to Layer-2 deterministic only after N≥3
 *    verified fills AND zero corrections; a correction resets the counter.
 * d. Free-text (textarea/long input) results used once, never cached.
 * e. Model version recorded per cache entry; version change invalidates.
 */

import { describe, expect, it } from 'vitest';
import {
  parseClosedVocab,
  isForbiddenField,
  type ClosedVocabAction,
} from '../src/main/llm-mapper';
import {
  fieldCacheKey,
  FieldMappingCache,
  FIELD_PROMOTION_THRESHOLD,
} from '../src/main/mapping-cache';

const PROFILE_KEYS = new Set([
  'first_name', 'last_name', 'full_name', 'email', 'phone', 'location',
  'linkedin', 'github', 'website', 'title', 'summary', 'years_experience',
]);

describe('a. closed vocabulary parse', () => {
  const ids = ['f1', 'f2', 'f3'];

  const actions = (out: unknown): Record<string, ClosedVocabAction> =>
    parseClosedVocab(ids, out, { profileKeys: PROFILE_KEYS });

  it('valid FILL / ASK_USER / SKIP are honored', () => {
    const r = actions({
      f1: { kind: 'FILL', profile_key: 'email' },
      f2: { kind: 'ASK_USER' },
      f3: { kind: 'SKIP' },
    });
    expect(r.f1).toEqual({ kind: 'FILL', profile_key: 'email' });
    expect(r.f2).toEqual({ kind: 'ASK_USER' });
    expect(r.f3).toEqual({ kind: 'SKIP' });
  });

  it('FILL with a profile key NOT in the confirmed set → ASK_USER', () => {
    const r = actions({ f1: { kind: 'FILL', profile_key: 'salary' } });
    expect(r.f1).toEqual({ kind: 'ASK_USER' });
  });

  it('raw value instead of an action → ASK_USER (no free text, ever)', () => {
    const r = actions({ f1: 'john@example.com' });
    expect(r.f1).toEqual({ kind: 'ASK_USER' });
  });

  it('FILL missing profile_key → ASK_USER', () => {
    const r = actions({ f1: { kind: 'FILL' } });
    expect(r.f1).toEqual({ kind: 'ASK_USER' });
  });

  it('unknown field id in the response → ignored (not in result)', () => {
    const r = actions({ hacker: { kind: 'FILL', profile_key: 'email' } });
    expect(r.hacker).toBeUndefined();
  });

  it('malformed JSON (caller passes undefined after failed parse) → all ASK_USER', () => {
    const r = parseClosedVocab(ids, undefined, { profileKeys: PROFILE_KEYS });
    for (const id of ids) expect(r[id]).toEqual({ kind: 'ASK_USER' });
  });

  it('every sent field id appears exactly once in the result', () => {
    const r = actions({});
    expect(Object.keys(r).sort()).toEqual([...ids].sort());
  });
});

describe('b. isForbiddenField — never-auto-answer list', () => {
  const forbidden = [
    'Are you legally authorized to work in the United States?',
    'Will you now or in the future require sponsorship?',
    'What are your salary expectations?',
    'Expected compensation range',
    'Please select your race/ethnicity (self-identification)',
    'Gender for EEO reporting',
    'Veteran status',
    'Do you have a criminal record?',
    'Have you ever been convicted of a felony?',
    'Are you willing to relocate?',
    'Willingness to relocate for this role',
    'I attest that the information above is true — signature',
    'Type your full name to sign this application',
  ];
  it.each(forbidden)('forbidden: %s', (label) => {
    expect(isForbiddenField(label)).toBe(true);
  });

  const allowed = [
    'First name', 'Last name', 'Email address', 'Phone number',
    'LinkedIn profile', 'Portfolio website', 'Years of experience',
    'Cover letter', 'Current city', 'GitHub URL',
  ];
  it.each(allowed)('allowed: %s', (label) => {
    expect(isForbiddenField(label)).toBe(false);
  });
});

describe('c. field cache key + promotion/demotion', () => {
  it('key changes with each component', () => {
    const base = ['workday', 'first name', 'text', '', 'personal info'];
    const k0 = fieldCacheKey(base[0], base[1], base[2], base[3], base[4]);
    expect(k0).toBe(fieldCacheKey('workday', ' First  NAME ', 'text', '', 'Personal  Info'));
    expect(k0).not.toBe(fieldCacheKey('greenhouse', base[1], base[2], base[3], base[4]));
    expect(k0).not.toBe(fieldCacheKey(base[0], base[1], 'select', base[3], base[4]));
    expect(k0).not.toBe(fieldCacheKey(base[0], base[1], base[2], 'a|b|c', base[4]));
    expect(k0).not.toBe(fieldCacheKey(base[0], base[1], base[2], base[3], 'other section'));
  });

  it('promotes only after N>=3 verified fills AND zero corrections', () => {
    const c = new FieldMappingCache();
    const key = fieldCacheKey('ats', 'email', 'email', '', '');
    expect(c.getPromoted(key, 'm1')).toBeNull();
    c.recordVerified(key, 'email', 'm1');
    c.recordVerified(key, 'email', 'm1');
    expect(c.getPromoted(key, 'm1')).toBeNull();
    c.recordVerified(key, 'email', 'm1');
    expect(c.getPromoted(key, 'm1')).toBe('email');
    expect(FIELD_PROMOTION_THRESHOLD).toBe(3);
  });

  it('a correction resets the counter and demotes a promoted entry', () => {
    const c = new FieldMappingCache();
    const key = fieldCacheKey('ats', 'email', 'email', '', '');
    for (let i = 0; i < 3; i++) c.recordVerified(key, 'email', 'm1');
    expect(c.getPromoted(key, 'm1')).toBe('email');
    c.recordCorrection(key, 'm1');
    expect(c.getPromoted(key, 'm1')).toBeNull();
    // strike 1 of 2: one more correction retires
    c.recordVerified(key, 'email', 'm1');
    c.recordVerified(key, 'email', 'm1');
    c.recordVerified(key, 'email', 'm1');
    expect(c.getPromoted(key, 'm1')).toBe('email');
    c.recordCorrection(key, 'm1');
    expect(c.getPromoted(key, 'm1')).toBeNull();
    c.recordVerified(key, 'email', 'm1');
    c.recordVerified(key, 'email', 'm1');
    c.recordVerified(key, 'email', 'm1');
    expect(c.getPromoted(key, 'm1')).toBeNull(); // 2 strikes → retired
  });

  it('cached mapping respects the promotion counter per key', () => {
    const c = new FieldMappingCache();
    const k1 = fieldCacheKey('ats', 'email', 'email', '', '');
    const k2 = fieldCacheKey('ats', 'phone', 'tel', '', '');
    for (let i = 0; i < 3; i++) c.recordVerified(k1, 'email', 'm1');
    c.recordVerified(k2, 'phone', 'm1');
    expect(c.getPromoted(k1, 'm1')).toBe('email');
    expect(c.getPromoted(k2, 'm1')).toBeNull();
  });
});

describe('d. free-text results are never cached', () => {
  it('recordVerified with isFreeText does not count toward promotion', () => {
    const c = new FieldMappingCache();
    const key = fieldCacheKey('ats', 'cover letter', 'textarea', '', '');
    for (let i = 0; i < 5; i++) c.recordVerified(key, 'summary', 'm1', { isFreeText: true });
    expect(c.getPromoted(key, 'm1')).toBeNull();
  });

  it('input_type textarea/long-input is gated out by cacheable()', () => {
    expect(FieldMappingCache.cacheable('textarea', 'cover letter')).toBe(false);
    expect(FieldMappingCache.cacheable('text', 'cover letter')).toBe(false);
    expect(FieldMappingCache.cacheable('text', 'first name')).toBe(true);
    expect(FieldMappingCache.cacheable('email', 'email address')).toBe(true);
    // The discipline: apply-agent only records verified fills when
    // cacheable(input_type, label) — free-text results are used once.
  });
});

describe('e. model version invalidation', () => {
  it('a model version change invalidates promoted entries', () => {
    const c = new FieldMappingCache();
    const key = fieldCacheKey('ats', 'email', 'email', '', '');
    for (let i = 0; i < 3; i++) c.recordVerified(key, 'email', 'glm-5.3-flash');
    expect(c.getPromoted(key, 'glm-5.3-flash')).toBe('email');
    expect(c.getPromoted(key, 'glm-6-turbo')).toBeNull();
    // Re-learning under the new model starts fresh, and does not resurrect old.
    for (let i = 0; i < 2; i++) c.recordVerified(key, 'email', 'glm-6-turbo');
    expect(c.getPromoted(key, 'glm-6-turbo')).toBeNull();
    expect(c.getPromoted(key, 'glm-5.3-flash')).toBeNull();
  });
});
