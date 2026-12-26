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

  // ── r23 (#457 follow-ups): extraction must be stable across Ashby's render
  // variants — r20's render exposed the config-blob key; r23b's exposed none
  // of the previously-handled variants. The enterprise flavor loads
  // recaptcha/enterprise.js?render=<key> and the rendered widget iframe
  // carries the sitekey as its k= parameter; the grecaptcha.enterprise
  // handle marks the enterprise flavor (measured live: execute/ready/
  // enterprise/getPageId).
  it('extracts the sitekey from an enterprise.js render param and marks enterprise', () => {
    const html =
      '<script src="https://www.google.com/recaptcha/enterprise.js?render=ENTKEY12345678901234567890"></script>' +
      '<script>window.__S={"recaptchaUniversalPublicSiteKey":"ENTKEY12345678901234567890"}</script>';
    const w = extractCaptchaWidget(html);
    expect(w).toEqual({
      kind: 'recaptcha',
      sitekey: 'ENTKEY12345678901234567890',
      enterprise: true
    });
    // r31 (r21-diag #434): the render param alone is NOT score evidence for
    // the ENTERPRISE flavor — the old `enterprise + render ⇒ v3` inference
    // is exactly the class mismatch that made 2Captcha return
    // ERROR_CAPTCHA_UNSOLVABLE for the checkbox widget (r19/r20/r21-diag).
    // Without an action/min_score config the class stays undetermined here;
    // the submit-flow extraction resolves it once the widget renders.
    expect((w as { recaptchaV3?: boolean }).recaptchaV3).toBeUndefined();
  });

  it('extracts the sitekey from the rendered recaptcha iframe k= parameter (r23b shape)', () => {
    const html =
      '<div class="g-recaptcha" data-sitekey=""></div>' +
      '<script>grecaptcha.enterprise.execute()</script>' +
      '<iframe src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=IFRAMEKEY1234567890123456&co=aHR0cy4.&hl=en" title="recaptcha"></iframe>';
    const w = extractCaptchaWidget(html);
    expect(w).toEqual({
      kind: 'recaptcha',
      sitekey: 'IFRAMEKEY1234567890123456',
      // r31 (r21-diag #434): a rendered api2/anchor iframe IS the visible
      // checkbox widget — marked so the solver never sends the score job.
      checkbox: true,
      enterprise: true
    });
  });

  it('marks enterprise when the page uses the grecaptcha.enterprise handle', () => {
    const html =
      '<script>window.__S={"recaptchaUniversalPublicSiteKey":"6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ"}</script>' +
      '<script>grecaptcha.enterprise.execute()</script>';
    const w = extractCaptchaWidget(html);
    expect(w).toMatchObject({ kind: 'recaptcha', enterprise: true });
    // r31 (r21-diag #434): the MEASURED Joko/Ashby shape — the universal-key
    // config blob + the enterprise handle, NO extractable action. The old
    // v3ish inference (the r19/r20 classification) sent the score job here
    // and the workers returned ERROR_CAPTCHA_UNSOLVABLE. The class is
    // undetermined without score evidence; the submit-flow extraction
    // resolves it from the lazy-rendered anchor.
    expect((w as { recaptchaV3?: boolean }).recaptchaV3).toBeUndefined();
  });

  it('still returns null for a render with no extractable variant — the caller records the verdict explicitly', () => {
    expect(
      extractCaptchaWidget('<div id="form"><p>no captcha markers at all</p></div>')
    ).toBeNull();
  });

  // ── r18 (#434 gap 2): Ashby loads reCAPTCHA v3 (score-based, no user
  // challenge) via api.js?render=<sitekey>. 2Captcha REJECTS a v3 job
  // submitted without version=v3 (~27s live) — the widget must say v3 so the
  // solver submits the right job type.
  it('marks an Ashby-style universal key as reCAPTCHA v3 (api.js?render=<sitekey>)', () => {
    const html =
      '<script src="https://www.google.com/recaptcha/api.js?render=6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ"></script>' +
      '<script>window.__APP_SETTINGS={"recaptchaUniversalPublicSiteKey":"6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ"}</script>';
    expect(extractCaptchaWidget(html)).toEqual({
      kind: 'recaptcha',
      sitekey: '6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ',
      recaptchaV3: true
    });
  });

  it('keeps a v2 explicit-render widget non-v3', () => {
    const html =
      '<script src="https://www.google.com/recaptcha/api.js?onload=onloadCb&render=explicit"></script>' +
      '<div class="g-recaptcha" data-sitekey="rk1"></div>';
    const w = extractCaptchaWidget(html);
    expect(w).toEqual({ kind: 'recaptcha', sitekey: 'rk1' });
    expect((w as { recaptchaV3?: boolean }).recaptchaV3).toBeFalsy();
  });

  it('captures the grecaptcha.execute action when the page declares one', () => {
    const html =
      '<script src="https://www.google.com/recaptcha/api.js?render=rk3"></script>' +
      '<script>grecaptcha.execute("rk3", {action: "application_submit"})</script>';
    expect(extractCaptchaWidget(html)).toEqual({
      kind: 'recaptcha',
      sitekey: 'rk3',
      recaptchaV3: true,
      action: 'application_submit'
    });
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

  // ── r18 (#434 gap 2): 2Captcha rejects a v3 job submitted without
  // version=v3 (observed live: rejection in ~27s on Ashby). The v3 job type
  // per 2Captcha's API docs: method=userrecaptcha + googlekey + pageurl +
  // version=v3 + action (default verify).
  it('a v3 widget submits version=v3 with the action — and a v2 widget never does', async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seenUrls.push(String(url));
        if (String(url).includes('in.php')) {
          return new Response(JSON.stringify({ status: 1, request: 'reqV3' }));
        }
        return new Response(JSON.stringify({ status: 1, request: 'TOKEN_V3' }));
      }) as unknown as typeof fetch
    );
    const token = await solveCaptcha({
      apiKey: KEY,
      kind: 'recaptcha',
      sitekey: 'rk3',
      pageUrl: 'https://jobs.ashbyhq.com/x/application',
      recaptchaV3: true,
      action: 'application_submit',
      pollIntervalMs: 1,
      deadlineMs: 5_000
    });
    expect(token).toBe('TOKEN_V3');
    const submitUrl = seenUrls.find((u) => u.includes('in.php')) ?? '';
    expect(submitUrl).toContain('version=v3');
    expect(submitUrl).toContain('action=application_submit');
    expect(submitUrl).toContain('googlekey=rk3');
    expect(submitUrl).toContain('pageurl=');

    // Regression: a v2 job must NOT carry the v3 version marker.
    seenUrls.length = 0;
    await solveCaptcha({
      apiKey: KEY,
      kind: 'recaptcha',
      sitekey: 'rk1',
      pageUrl: 'https://ats.example/apply',
      pollIntervalMs: 1,
      deadlineMs: 5_000
    });
    const v2Url = seenUrls.find((u) => u.includes('in.php')) ?? '';
    expect(v2Url).not.toContain('version=v3');
  });

  // ── r19 (#434 final gaps): the v3 job ran 162s then ERROR_CAPTCHA_UNSOLVABLE
  // on Ashby's universal key — the docs' own note says scores above 0.3 are
  // "almost impossible" and the default min_score is 0.4. A v3 job must send
  // min_score explicitly (0.3 default, overridable).
  it('a v3 job carries min_score (0.3 default) — the documented working score', async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seenUrls.push(String(url));
        if (String(url).includes('in.php')) {
          return new Response(JSON.stringify({ status: 1, request: 'reqV3' }));
        }
        return new Response(JSON.stringify({ status: 1, request: 'TOKEN_V3' }));
      }) as unknown as typeof fetch
    );
    await solveCaptcha({
      apiKey: KEY,
      kind: 'recaptcha',
      sitekey: 'rk3',
      pageUrl: 'https://jobs.ashbyhq.com/x/application',
      recaptchaV3: true,
      pollIntervalMs: 1,
      deadlineMs: 5_000
    });
    const submitUrl = seenUrls.find((u) => u.includes('in.php')) ?? '';
    expect(submitUrl).toContain('version=v3');
    expect(submitUrl).toContain('min_score=0.3');
  });

  it('a v3 min_score override travels verbatim', async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seenUrls.push(String(url));
        if (String(url).includes('in.php')) {
          return new Response(JSON.stringify({ status: 1, request: 'reqV3' }));
        }
        return new Response(JSON.stringify({ status: 1, request: 'TOKEN_V3' }));
      }) as unknown as typeof fetch
    );
    await solveCaptcha({
      apiKey: KEY,
      kind: 'recaptcha',
      sitekey: 'rk3',
      pageUrl: 'https://jobs.ashbyhq.com/x/application',
      recaptchaV3: true,
      minScore: 0.5,
      pollIntervalMs: 1,
      deadlineMs: 5_000
    });
    const submitUrl = seenUrls.find((u) => u.includes('in.php')) ?? '';
    expect(submitUrl).toContain('min_score=0.5');
  });

  // ── r23: the Ashby universal key is ENTERPRISE (grecaptcha.enterprise
  // measured live) — the enterprise flag must reach the in.php job
  // (enterprise=1 per 2Captcha's enterprise parameters).
  it('an enterprise v3 job carries enterprise=1 alongside version=v3', async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seenUrls.push(String(url));
        if (String(url).includes('in.php')) {
          return new Response(JSON.stringify({ status: 1, request: 'reqEnt' }));
        }
        return new Response(JSON.stringify({ status: 1, request: 'TOKEN_ENT' }));
      }) as unknown as typeof fetch
    );
    const token = await solveCaptcha({
      apiKey: KEY,
      kind: 'recaptcha',
      sitekey: 'ENTKEY',
      pageUrl: 'https://jobs.ashbyhq.com/x/application',
      recaptchaV3: true,
      enterprise: true,
      pollIntervalMs: 1,
      deadlineMs: 5_000
    });
    expect(token).toBe('TOKEN_ENT');
    const submitUrl = seenUrls.find((u) => u.includes('in.php')) ?? '';
    expect(submitUrl).toContain('enterprise=1');
    expect(submitUrl).toContain('version=v3');
    expect(submitUrl).toContain('min_score=0.3');
    // And a non-enterprise job never carries the flag.
    seenUrls.length = 0;
    await solveCaptcha({
      apiKey: KEY,
      kind: 'recaptcha',
      sitekey: 'rk1',
      pageUrl: 'https://x.example',
      recaptchaV3: true,
      pollIntervalMs: 1,
      deadlineMs: 5_000
    });
    expect((seenUrls.find((u) => u.includes('in.php')) ?? '')).not.toContain('enterprise=1');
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
