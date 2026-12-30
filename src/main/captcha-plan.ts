/**
 * Playbook-coverage audit slice 3 — captchas as first-class PLAN inputs
 * (docs/RESEARCH-ats-form-playbooks.md §12 move 3).
 *
 * The metadata layer tells the agent which captcha will appear at submit
 * BEFORE filling begins, so the token path is planned rather than discovered
 * mid-click. The per-ATS expectations below are the research doc's own
 * per-section Captcha notes, carried as data:
 *
 *  - Greenhouse: embedded "built-in spam protection" — invisible
 *    reCAPTCHA-style tokens observed on live boards (§1).
 *  - Ashby: reCAPTCHA ENTERPRISE via the universal key — the documented open
 *    blocker (§2; 2Captcha standard v3 returned UNSOLVABLE on it, r19/r20).
 *  - Lever: hCaptcha/reCAPTCHA on SOME tenants at submit (§3).
 *  - Workday (§4), SmartRecruiters (§5), Workable (§6), Recruitee (§7),
 *    Breezy (§8), BambooHR (§9): not standard — the runtime classify
 *    (#533's DOM-signature route) remains the enforcement; this plan is the
 *    heads-up, never a substitute for detection.
 */

import type { AtsName } from './ats-recipes';

export type CaptchaPlanClass =
  | 'recaptcha'
  | 'recaptcha-enterprise'
  | 'hcaptcha-or-recaptcha';

/** The documented captcha expectation per ATS. Null = not standard on the
 * application flow (verify per tenant — detection stays runtime). */
export function expectedCaptchaForAts(ats: AtsName | 'unknown'): CaptchaPlanClass | null {
  switch (ats) {
    case 'greenhouse':
      return 'recaptcha';
    case 'ashby':
      return 'recaptcha-enterprise';
    case 'lever':
      return 'hcaptcha-or-recaptcha';
    default:
      return null;
  }
}

/** The human plan line for the activity feed. */
export function CAPTCHA_PLAN_MESSAGE(ats: AtsName | 'unknown'): string {
  const expected = expectedCaptchaForAts(ats);
  if (!expected) {
    return `captcha plan: no captcha is standard for ${ats} at submit — the runtime classifier stands guard`;
  }
  if (expected === 'recaptcha-enterprise') {
    return 'captcha plan: Ashby enterprise reCAPTCHA at submit (known blocker — the run may pause unknown-submit with a verification path)';
  }
  if (expected === 'hcaptcha-or-recaptcha') {
    return 'captcha plan: some Lever tenants show hCaptcha/reCAPTCHA at submit — the classifier routes it when present';
  }
  return `captcha plan: reCAPTCHA expected at submit — the token path is planned, not discovered mid-click`;
}