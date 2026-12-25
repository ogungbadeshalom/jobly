import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  extractCaptchaWidget,
  solveCaptcha,
  injectCaptchaToken,
  registerCaptchaSecret,
  redactCaptchaSecrets
} from '../src/main/captcha-solver';
import { sanitizeDetail } from '../src/main/agent-activity';

/**
 * Issue #297 — 2Captcha auto-solve. All HTTP mocked; no live 2Captcha calls.
 * The API key never appears in any output surface (redaction hard rule).
 */

const KEY = 'e2ctestkey0000000000000000000000aa';
registerCaptchaSecret(KEY);

describe('sitekey extraction per widget type', () => {
  it('finds g-recaptcha data-sitekey', () => {
    expect(
      extractCaptchaWidget('<div class="g-recaptcha" data-sitekey="rk1"></div>')
    ).toEqual({ kind: 'recaptcha', sitekey: 'rk1' });
  });

  it('finds reCAPTCHA v2 via .g-recaptcha render param', () => {
    expect(
      extractCaptchaWidget(
        '<div class="g-recaptcha"></div><script>grecaptcha.render(document.querySelector(".g-recaptcha"), {sitekey: "rk2"});</script>'
      )
    ).toEqual({ kind: 'recaptcha', sitekey: 'rk2' });
  });

  it('finds h-captcha data-sitekey', () => {
    expect(
      extractCaptchaWidget('<div class="h-captcha" data-sitekey="hk1"></div>')
    ).toEqual({ kind: 'hcaptcha', sitekey: 'hk1' });
  });

  it('finds cf-turnstile data-sitekey', () => {
    expect(
      extractCaptchaWidget('<div class="cf-turnstile" data-sitekey="tk1"></div>')
    ).toEqual({ kind: 'turnstile', sitekey: 'tk1' });
  });

  it('finds the sitekey in an Ashby-style universal-key JSON config (r17/r18 live gap)', () => {
    // Ashby embeds the recaptcha sitekey in its page config JSON — no
    // data-sitekey attribute and no grecaptcha.render call anywhere in the
    // served HTML. Observed live: "recaptchaUniversalPublicSiteKey":"6Le…".
    const html =
      '<script>window.__APP_SETTINGS={"recaptchaUniversalPublicSiteKey":"6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ","OtherFlag":true}</script>';
    expect(extractCaptchaWidget(html)).toEqual({
      kind: 'recaptcha',
      sitekey: '6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ'
    });
  });

  it('returns null on clean markup', () => {
    expect(extractCaptchaWidget('<form><input name="email"></form>')).toBeNull();
  });
});

describe('solveCaptcha (2Captcha REST client, mocked HTTP)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('submits, polls until ready and resolves the token', async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seenUrls.push(String(url));
        if (String(url).includes('in.php')) {
          return new Response(JSON.stringify({ status: 1, request: 'req123' }));
        }
        const call = seenUrls.filter((u) => u.includes('res.php')).length;
        return new Response(
          JSON.stringify(
            call === 1
              ? { status: 0, request: 'CAPCHA_NOT_READY' }
              : { status: 1, request: 'TOKEN_OK' }
          )
        );
      }) as unknown as typeof fetch
    );
    const token = await solveCaptcha({
      apiKey: KEY,
      kind: 'recaptcha',
      sitekey: 'rk1',
      pageUrl: 'https://ats.example/apply',
      pollIntervalMs: 1,
      deadlineMs: 5_000
    });
    expect(token).toBe('TOKEN_OK');
    // The key travels only inside the outgoing request.
    const submitUrl = seenUrls.find((u) => u.includes('in.php')) ?? '';
    expect(submitUrl).toContain(KEY);
  });

  it('rejects on a 2Captcha ERROR_* submit response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ status: 0, request: 'ERROR_BAD_KEY' }))) as unknown as typeof fetch
    );
    await expect(
      solveCaptcha({
        apiKey: KEY,
        kind: 'hcaptcha',
        sitekey: 'hk1',
        pageUrl: 'https://x.example',
        pollIntervalMs: 1,
        deadlineMs: 5_000
      })
    ).rejects.toThrow('ERROR_BAD_KEY');
  });

  it('rejects on poll timeout past the deadline', async () => {
    let submits = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('in.php')) {
          submits += 1;
          return new Response(JSON.stringify({ status: 1, request: 'req1' }));
        }
        void submits;
        return new Response(JSON.stringify({ status: 0, request: 'CAPCHA_NOT_READY' }));
      }) as unknown as typeof fetch
    );
    await expect(
      solveCaptcha({
        apiKey: KEY,
        kind: 'turnstile',
        sitekey: 'tk1',
        pageUrl: 'https://x.example',
        pollIntervalMs: 1,
        deadlineMs: 30
      })
    ).rejects.toThrow(/timed out/i);
  });
});

describe('injectCaptchaToken', () => {
  it('fills the response textarea and fires the page callback best-effort', async () => {
    const evals: string[] = [];
    const args: unknown[] = [];
    const page = {
      evaluate: async (fn: unknown, arg: unknown) => {
        evals.push(String((fn as { toString(): string }).toString()));
        args.push(arg);
        return true;
      }
    };
    await injectCaptchaToken(page as never, 'recaptcha', 'TOK');
    // Field id travels as the arg (closures don't serialize into the page).
    expect(JSON.stringify(args)).toContain('g-recaptcha-response');
    const script = evals.join('\n');
    expect(script).toContain('getElementById');
    expect(script).toContain('onSuccess');
  });

  it('does not throw when the page evaluation fails', async () => {
    const page = { evaluate: async () => { throw new Error('page closed'); } };
    await expect(injectCaptchaToken(page as never, 'hcaptcha', 'TOK')).resolves.toBe(false);
  });
});

describe('key redaction (hard rule)', () => {
  it('scrubs the key from activity sanitizeDetail output', () => {
    const out = sanitizeDetail(`2Captcha solve failed: bad key ${KEY} on page`);
    expect(out).not.toContain(KEY);
    expect(out).toContain('[redacted]');
  });

  it('redactCaptchaSecrets works standalone', () => {
    expect(redactCaptchaSecrets(`err ${KEY} end`)).toBe('err [redacted] end');
  });

  it('survives key reset (a new key is scrubbed too)', () => {
    const k2 = 'anothersecretkey0000000000000000000000';
    registerCaptchaSecret(k2);
    expect(redactCaptchaSecrets(`x ${k2} y`)).toBe('x [redacted] y');
  });
});
