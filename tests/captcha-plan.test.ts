import { describe, it, expect } from 'vitest';
import { expectedCaptchaForAts, CAPTCHA_PLAN_MESSAGE } from '../src/main/captcha-plan';

/**
 * Playbook-coverage audit slice 3 — captchas as first-class PLAN inputs
 * (docs/RESEARCH-ats-form-playbooks.md §12 move 3): "the metadata layer tells
 * the agent which captcha will appear at submit BEFORE filling begins so the
 * token path is planned, not discovered mid-click."
 *
 * The documented per-ATS expectations (the research's per-section Captcha
 * notes): Greenhouse embeds invisible reCAPTCHA-style protection; Ashby's
 * enterprise reCAPTCHA is the known open blocker; Lever shows hCaptcha/
 * reCAPTCHA on SOME tenants; the shared engines + Workday are not standard
 * (verify per tenant — the runtime classify (#533) stays the enforcement).
 */

describe('captcha plan — the documented per-ATS expectations', () => {
  it('maps the documented captcha classes per ATS', () => {
    expect(expectedCaptchaForAts('greenhouse')).toBe('recaptcha');
    expect(expectedCaptchaForAts('ashby')).toBe('recaptcha-enterprise');
    expect(expectedCaptchaForAts('lever')).toBe('hcaptcha-or-recaptcha');
  });

  it('the engines with no standard captcha plan null (the runtime classify stays the enforcement)', () => {
    expect(expectedCaptchaForAts('workday')).toBeNull();
    expect(expectedCaptchaForAts('smartrecruiters')).toBeNull();
    expect(expectedCaptchaForAts('workable')).toBeNull();
    expect(expectedCaptchaForAts('recruitee')).toBeNull();
    expect(expectedCaptchaForAts('bamboohr')).toBeNull();
    expect(expectedCaptchaForAts('breezy')).toBeNull();
    expect(expectedCaptchaForAts('icims')).toBeNull();
    expect(expectedCaptchaForAts('unknown')).toBeNull();
  });

  it('exposes a human plan line for the activity feed', () => {
    expect(CAPTCHA_PLAN_MESSAGE('greenhouse')).toContain('reCAPTCHA');
    expect(CAPTCHA_PLAN_MESSAGE('workday')).toContain('no captcha is standard');
  });
});