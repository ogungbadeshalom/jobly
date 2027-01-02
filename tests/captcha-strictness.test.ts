import { describe, it, expect } from 'vitest';
import {
  extractCaptchaWidget,
  formatCaptchaSkipReason
} from '../src/main/captcha-solver';

/**
 * Issue #558 §3 (PR-4) — CAPTCHA RULES.
 * "on any captcha/OTP failure → honest skip, log host + sitekey + action.
 * reCAPTCHA v3: FIRST try the page's own token untouched; only if absent use
 * 2Captcha with exact sitekey+action+enterprise flag, submit within 120s."
 *
 * The honest skip reason must name the HOST + SITEKEY + ACTION so an operator
 * (and the analytics axis) can see which captcha on which site was skipped —
 * never a bare "unsolvable". The v3 own-token-first ordering is pinned by
 * the existing hasInjectedCaptchaToken check; this suite pins the log shape.
 */

describe('PR-4 — honest captcha skip reason (host + sitekey + action)', () => {
  it('formats a widget-less no-key skip naming host + kind + sitekey when known', () => {
    const r = formatCaptchaSkipReason({
      host: 'jobs.ashbyhq.com',
      widget: extractCaptchaWidget(
        '<div class="g-recaptcha" data-sitekey="6Lezzz"></div>'
      ),
      cause: 'no solver key configured and no widget class extractable'
    });
    expect(r).toContain('captcha');
    expect(r).toContain('jobs.ashbyhq.com');
    expect(r).toContain('6Lezzz');
  });

  it('includes the action for a reCAPTCHA v3 widget', () => {
    const r = formatCaptchaSkipReason({
      host: 'apply.workable.com',
      widget: {
        kind: 'recaptcha',
        sitekey: 'rk-v3',
        recaptchaV3: true,
        action: 'submit_application'
      },
      cause: 'solver failed'
    });
    expect(r).toContain('apply.workable.com');
    expect(r).toContain('rk-v3');
    expect(r).toContain('submit_application');
  });

  it('an honest skip is never fabricated: a real cause is always present', () => {
    const r = formatCaptchaSkipReason({
      host: 'ats.example',
      widget: { kind: 'hcaptcha', sitekey: 'hk' },
      cause: 'unsolvable: no solver key configured'
    });
    expect(r).toContain('unsolvable');
    expect(r).not.toContain('solved');
  });
});