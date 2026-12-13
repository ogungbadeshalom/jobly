import { describe, it, expect } from 'vitest';
import {
  detectOtpField,
  extractOtpCode,
  findLatestOtp,
  pollForOtp,
  isSendCodeControl,
  OTP_TIMEOUT_MESSAGE,
  type OtpMail
} from '../src/main/apply-otp';

describe('detectOtpField (issue #123 heuristic)', () => {
  it('flags a field named "otp"', () => {
    expect(detectOtpField({ id: 'otp', label: '', nameAttr: 'otp', type: 'text' })).not.toBeNull();
  });

  it('flags a verification-code label', () => {
    expect(
      detectOtpField({ id: 'f1', label: 'Enter your verification code', nameAttr: '', type: 'text' })
    ).not.toBeNull();
  });

  it('flags "confirmation code" / "one-time password" / "email code"', () => {
    for (const label of ['Confirmation code', 'One-time password', 'Email code', '6-digit code']) {
      expect(detectOtpField({ id: 'f', label, nameAttr: '', type: 'text' })).not.toBeNull();
    }
  });

  it('does NOT flag ordinary text fields', () => {
    expect(
      detectOtpField({ id: 'zip', label: 'Postal code', nameAttr: 'zip', type: 'text' })
    ).toBeNull();
    expect(
      detectOtpField({ id: 'phone', label: 'Phone number', nameAttr: 'phone', type: 'tel' })
    ).toBeNull();
    expect(
      detectOtpField({ id: 'email', label: 'Email address', nameAttr: 'email', type: 'email' })
    ).toBeNull();
  });

  it('does NOT flag "coupon code" (promo, not verification)', () => {
    expect(
      detectOtpField({ id: 'promo', label: 'Coupon code', nameAttr: 'promo', type: 'text' })
    ).toBeNull();
  });

  it('matches on nameAttr when the label is empty', () => {
    expect(detectOtpField({ id: 'x', label: '', nameAttr: 'verification_code', type: 'text' })).not.toBeNull();
  });

  it('flags via placeholder/aria-label hints (PM supplement pt 1)', () => {
    expect(detectOtpField({ id: 'f2', label: '', nameAttr: '', type: 'text', placeholder: 'Enter the 6-digit code' })).not.toBeNull();
    expect(detectOtpField({ id: 'f3', label: '', nameAttr: '', type: 'text', ariaLabel: 'Verification code input' })).not.toBeNull();
  });

  it('flags numeric-keypad inputs (inputmode=numeric, maxlength 4-8)', () => {
    expect(detectOtpField({ id: 'f4', label: '', nameAttr: '', type: 'text', inputMode: 'numeric', maxLength: '6' })).not.toBeNull();
    expect(detectOtpField({ id: 'f5', label: '', nameAttr: '', type: 'text', inputMode: 'numeric', maxLength: '10' })).toBeNull();
    expect(detectOtpField({ id: 'f6', label: '', nameAttr: '', type: 'text', inputMode: 'numeric' })).toBeNull();
    // a postal-code field with maxlength 5 is NOT an OTP despite inputmode
    expect(detectOtpField({ id: 'zip', label: 'ZIP', nameAttr: 'zip', type: 'text', inputMode: 'numeric', maxLength: '5' })).toBeNull();
  });

  it('never flags non-text controls (select/checkbox/file)', () => {
    expect(detectOtpField({ id: 'otp', label: 'OTP', nameAttr: 'otp', type: 'select' })).toBeNull();
    expect(detectOtpField({ id: 'otp', label: 'OTP', nameAttr: 'otp', type: 'checkbox' })).toBeNull();
    expect(detectOtpField({ id: 'otp', label: 'OTP', nameAttr: 'otp', type: 'file' })).toBeNull();
  });
});

describe('isSendCodeControl', () => {
  it('recognizes send-code buttons', () => {
    for (const t of ['Send code', 'Send OTP', 'Get verification code', 'Resend code']) {
      expect(isSendCodeControl(t)).toBe(true);
    }
  });

  it('ignores unrelated buttons', () => {
    for (const t of ['Submit', 'Apply', 'Next', 'Save application']) {
      expect(isSendCodeControl(t)).toBe(false);
    }
  });
});

describe('extractOtpCode (4-8 digit, context-guarded)', () => {
  it('extracts a 6-digit code from a keyword line', () => {
    expect(extractOtpCode('Your verification code is 481902. It expires in 10 minutes.')).toBe('481902');
  });

  it('extracts from subject-style text', () => {
    expect(extractOtpCode('Greenhouse: your code is 993 112')).toBe('993112');
  });

  it('does NOT return numbers that are part of a longer digit run', () => {
    expect(extractOtpCode('Order 12345678901 confirmation')).toBeNull();
  });

  it('prefers a code on a keyword line over a bare number elsewhere', () => {
    const text = 'Ticket 5555 created.\nVerification code: 736201';
    expect(extractOtpCode(text)).toBe('736201');
  });

  it('returns null for text with no plausible code', () => {
    expect(extractOtpCode('Welcome aboard! Your application was received.')).toBeNull();
  });

  it('extracts 4-digit and 8-digit codes', () => {
    expect(extractOtpCode('Your OTP: 4821')).toBe('4821');
    expect(extractOtpCode('code 11223344')).toBe('11223344');
  });

  it('rejects 9+ digit runs and 3-digit runs', () => {
    expect(extractOtpCode('code 123456789')).toBeNull();
    expect(extractOtpCode('code 123')).toBeNull();
  });
});

describe('findLatestOtp (recency window + sender hint)', () => {
  const mk = (over: Partial<OtpMail>): OtpMail => ({
    uid: 1,
    from: 'noreply@ats.example.com',
    subject: 'Your verification code',
    date: new Date(0).toISOString(),
    body: 'Your code is 111222',
    ...over
  });

  it('returns the newest message with a code inside the window', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const msgs = [
      mk({ uid: 1, date: '2026-01-01T11:50:00Z', body: 'code 111222' }),
      mk({ uid: 2, date: '2026-01-01T11:58:00Z', body: 'code 333444' })
    ];
    const r = findLatestOtp(msgs, { now, withinMs: 5 * 60_000 });
    expect(r?.code).toBe('333444');
    expect(r?.uid).toBe(2);
  });

  it('ignores messages older than the window', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const msgs = [mk({ date: '2026-01-01T11:00:00Z', body: 'code 111222' })];
    expect(findLatestOtp(msgs, { now, withinMs: 5 * 60_000 })).toBeNull();
  });

  it('filters by sender hint (ATS domain)', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const msgs = [
      mk({ from: 'newsletter@spam.example', date: '2026-01-01T11:59:00Z', body: 'code 999888' }),
      mk({ from: 'noreply@icims.com', date: '2026-01-01T11:58:00Z', body: 'code 777666' })
    ];
    const r = findLatestOtp(msgs, { now, withinMs: 5 * 60_000, senderHint: 'icims.com' });
    expect(r?.code).toBe('777666');
  });

  it('returns null when no message contains a code', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const msgs = [mk({ date: '2026-01-01T11:59:00Z', body: 'Thanks for applying!' })];
    expect(findLatestOtp(msgs, { now, withinMs: 5 * 60_000 })).toBeNull();
  });

  it('accepts a pre-parsed numeric date (ms since epoch) as well as ISO', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const msgs = [mk({ date: String(now - 60_000), body: 'code 424242' })];
    expect(findLatestOtp(msgs, { now, withinMs: 5 * 60_000 })?.code).toBe('424242');
  });
});

describe('pollForOtp (timeout ≈2 min, clear user-facing message)', () => {
  it('returns the code once the fetcher yields a matching message', async () => {
    let calls = 0;
    const result = await pollForOtp(
      {
        fetchMessages: async () => {
          calls += 1;
          return calls >= 3
            ? [{ uid: 9, from: 'a@b.com', subject: 'code', date: new Date().toISOString(), body: 'code 654321' }]
            : [];
        }
      },
      { timeoutMs: 10_000, intervalMs: 0, sleep: async () => {} }
    );
    expect(result).toEqual({ ok: true, code: '654321' });
    expect(calls).toBe(3);
  });

  it('times out with the user-facing message after the window', async () => {
    const result = await pollForOtp(
      { fetchMessages: async () => [] },
      { timeoutMs: 5, intervalMs: 0, sleep: async () => {} }
    );
    expect(result).toEqual({ ok: false, reason: OTP_TIMEOUT_MESSAGE });
  });

  it('survives fetch errors and keeps polling', async () => {
    let calls = 0;
    const result = await pollForOtp(
      {
        fetchMessages: async () => {
          calls += 1;
          if (calls < 3) throw new Error('imap hiccup');
          return [{ uid: 2, from: 'a@b.com', subject: 's', date: new Date().toISOString(), body: 'otp 909090' }];
        }
      },
      { timeoutMs: 20_000, intervalMs: 0, sleep: async () => {} }
    );
    expect(result).toEqual({ ok: true, code: '909090' });
  });
});

describe('captcha detection (issue #123 part B — human-in-the-loop)', () => {
  it('detects h-captcha-response fields', async () => {
    const { detectCaptchaField } = await import('../src/main/apply-otp');
    expect(detectCaptchaField({ id: 'h-captcha-response', label: '', nameAttr: 'h-captcha-response', type: 'textarea' })).toBe(true);
  });

  it('detects recaptcha and turnstile fields', async () => {
    const { detectCaptchaField } = await import('../src/main/apply-otp');
    expect(detectCaptchaField({ id: 'g-recaptcha-response', label: '', nameAttr: 'g-recaptcha-response', type: 'textarea' })).toBe(true);
    expect(detectCaptchaField({ id: 'cf-turnstile-response', label: '', nameAttr: 'cf-turnstile-response', type: 'text' })).toBe(true);
  });

  it('does not flag ordinary fields', async () => {
    const { detectCaptchaField } = await import('../src/main/apply-otp');
    expect(detectCaptchaField({ id: 'name', label: 'Full name', nameAttr: 'name', type: 'text' })).toBe(false);
  });

  it('detects captcha widget markup in page HTML (iframe/script markers)', async () => {
    const { detectCaptchaInHtml } = await import('../src/main/apply-otp');
    expect(detectCaptchaInHtml('<iframe src="https://newassets.hcaptcha.com/captcha/v1/...">')).toBe(true);
    expect(detectCaptchaInHtml('<div class="g-recaptcha" data-sitekey="x"></div>')).toBe(true);
    expect(detectCaptchaInHtml('<input name="cf-turnstile-response">')).toBe(true);
    expect(detectCaptchaInHtml('<form><input name="first_name"></form>')).toBe(false);
  });
});

describe('CAPTCHA_PAUSE_MESSAGE / OTP_PAUSE user-facing copy', () => {
  it('exposes the captcha pause message for the modal', async () => {
    const { CAPTCHA_PAUSE_MESSAGE } = await import('../src/main/apply-otp');
    expect(CAPTCHA_PAUSE_MESSAGE).toContain('CAPTCHA detected');
    expect(CAPTCHA_PAUSE_MESSAGE).toContain('solve it in the browser window');
  });

  it('OTP timeout message tells the user to check their inbox manually', () => {
    expect(OTP_TIMEOUT_MESSAGE).toBe('No verification code found — check your inbox manually');
  });
});

describe('privacy: OTP content never leaves the module surface (issue #123 hard rule)', () => {
  it('pollForOtp returns ONLY { ok, code } — no message bodies, subjects or senders', async () => {
    const result = await pollForOtp(
      {
        fetchMessages: async () => [
          {
            uid: 3,
            from: 'secret-sender@example.com',
            subject: 'confidential subject line',
            date: new Date().toISOString(),
            body: 'PRIVATE BODY TEXT — code 246810'
          }
        ]
      },
      { timeoutMs: 10_000, intervalMs: 0, sleep: async () => {} }
    );
    expect(result).toEqual({ ok: true, code: '246810' });
    const flat = JSON.stringify(result);
    expect(flat).not.toContain('secret-sender');
    expect(flat).not.toContain('PRIVATE BODY');
    expect(flat).not.toContain('confidential');
  });

  it('findLatestOtp result carries uid + code but not the raw body', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const r = findLatestOtp(
      [{ uid: 5, from: 'a@b.com', subject: 's', date: '2026-01-01T11:59:00Z', body: 'SUPER-SECRET-BODY code 135711' }],
      { now, withinMs: 60_000 }
    );
    expect(r?.code).toBe('135711');
    expect(JSON.stringify(r)).not.toContain('SUPER-SECRET-BODY');
  });
});
