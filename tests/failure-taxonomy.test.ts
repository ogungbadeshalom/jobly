import { describe, it, expect } from 'vitest';
import {
  TAXONOMY,
  FailureTaxonomy,
  classifyTaxonomy,
  taxonomyOfKind
} from '../src/main/failure-taxonomy';
import { classifyFailure } from '../src/main/run-report';

/**
 * PR-J §Failure taxonomy: every terminal failure carries exactly one enum
 * value. UNKNOWN_SUBMIT is a taxonomy value but is never success.
 */

describe('failure taxonomy enum', () => {
  it('exposes exactly the ten design values + the #558 fit-gate skip', () => {
    expect([...TAXONOMY]).toEqual([
      'BLOCKED_ANTIBOT',
      'CAPTCHA_FAILED',
      'FORM_VALIDATION',
      'NEEDS_USER',
      'SESSION_AUTH',
      'JOB_CLOSED',
      'DUPLICATE',
      'RECIPE_BROKEN',
      'INFRA',
      'UNKNOWN_SUBMIT',
      // Issue #558 §2: the apply gate's auto-skip (server fit below the
      // configured threshold — never attempted, logged, never "applied").
      'FIT_BELOW_THRESHOLD'
    ]);
  });

  it('maps the known failure vocabularies onto the enum', () => {
    expect(classifyTaxonomy('already applied to this job')).toBe('DUPLICATE');
    expect(classifyTaxonomy('application limit reached (per company)')).toBe('DUPLICATE');
    expect(classifyTaxonomy('apply by email only (jobs@acme.com)')).toBe('NEEDS_USER');
    expect(classifyTaxonomy('login-wall: sign in required')).toBe('SESSION_AUTH');
    expect(classifyTaxonomy('captcha detected on page')).toBe('CAPTCHA_FAILED');
    expect(classifyTaxonomy('blocked by antibot check')).toBe('BLOCKED_ANTIBOT');
    expect(classifyTaxonomy('required field validation failed')).toBe('FORM_VALIDATION');
    expect(classifyTaxonomy('no form found on page')).toBe('RECIPE_BROKEN');
    expect(classifyTaxonomy('page timed out')).toBe('INFRA');
    expect(classifyTaxonomy('net::ERR_CONNECTION_REFUSED')).toBe('INFRA');
    expect(classifyTaxonomy('window closed unexpectedly')).toBe('INFRA');
    expect(classifyTaxonomy('this job link looks broken (http(s) url)')).toBe('JOB_CLOSED');
    expect(classifyTaxonomy('something entirely novel happened')).toBe('UNKNOWN_SUBMIT');
    expect(classifyTaxonomy('')).toBe('UNKNOWN_SUBMIT');
  });

  it('bridges run-report FailureKind values onto the enum (exhaustive)', () => {
    const kinds = [
      'already_applied',
      'limit_reached',
      'job_email',
      'login_wall',
      'captcha',
      'form_not_loaded',
      'bad_link',
      'timeout',
      'network',
      'crashed',
      'unknown'
    ] as const;
    for (const k of kinds) {
      expect(TAXONOMY).toContain(taxonomyOfKind(k));
    }
    expect(taxonomyOfKind('unknown')).toBe('UNKNOWN_SUBMIT');
  });

  it('run-report failure classification feeds the taxonomy', () => {
    expect(taxonomyOfKind(classifyFailure('page timed out'))).toBe('INFRA');
    expect(taxonomyOfKind(classifyFailure('already applied'))).toBe('DUPLICATE');
  });
});
