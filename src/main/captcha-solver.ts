/**
 * Issue #297 — automated CAPTCHA solving via the user's own 2Captcha account.
 *
 * Compliance note: 2Captcha is a legitimate commercial solving service used
 * with the user's own paid API key. This is NOT stealth evasion — Jobly still
 * makes no attempt to disguise automation (guide §9 rule 4); when no key is
 * configured or a solve fails, the run falls back to the human-in-the-loop
 * pause (issue #123) unchanged.
 *
 * Key hygiene (hard rule): the API key lives only here (outgoing requests) and
 * in the encrypted credential store. Every redaction surface registers the key
 * via registerCaptchaSecret() so error strings can be scrubbed with
 * redactCaptchaSecrets() before they reach logs/activity/UI.
 *
 * Pure-ish and testable: HTTP goes through global fetch (mocked in tests), page
 * access through a minimal PageLike seam. No live 2Captcha calls in tests.
 */

/** Minimal page seam (playwright Page in production). */
export interface PageLike {
  evaluate: (fn: (arg: never) => unknown, arg?: unknown) => Promise<unknown>;
}

export type CaptchaKind = 'recaptcha' | 'hcaptcha' | 'turnstile';

export interface CaptchaWidget {
  kind: CaptchaKind;
  sitekey: string;
  /** r18 (#434 gap 2): reCAPTCHA v3 (score-based, no user challenge) — 2Captcha
   * rejects a v3 job submitted without version=v3 (~27s live on Ashby). */
  recaptchaV3?: boolean;
  /** The page's grecaptcha.execute action (v3 only; 2Captcha default: verify). */
  action?: string;
  /** r23: the ENTERPRISE flavor — Ashby loads grecaptcha.enterprise (measured
   * live: execute/ready/enterprise/getPageId). 2Captcha flags enterprise jobs
   * with enterprise=1 (in.php). */
  enterprise?: boolean;
}

/** ── Sitekey extraction (from page HTML) ──────────────────────────────── */

const DATA_SITEKEY_RE =
  /class="[^"]*(?:g-recaptcha|h-captcha|cf-turnstile)[^"]*"[^>]*data-sitekey="([^"]+)"/i;
const RENDER_SITEKEY_RE = /(?:grecaptcha|hcaptcha|turnstile)\.render\([\s\S]{0,300}?sitekey['"]?\s*[:=]\s*['"]([^'"]+)['"]/i;
// Ashby (observed live, r17/r18): the sitekey lives in the page's JSON
// config blob — no data-sitekey attribute and no grecaptcha.render call in
// the served HTML. The universal key is a Google reCAPTCHA key.
const CONFIG_SITEKEY_RE = /"recaptcha(?:Universal)?(?:Public)?SiteKey"\s*:\s*"([^"]+)"/i;
// reCAPTCHA v3 loads api.js (or ENTERPRISE.js) with render=<sitekey> (v2
// explicit-render uses render=explicit; a v2 widget div never carries a bare
// sitekey render).
const V3_RENDER_RE =
  /recaptcha\/(?:api|enterprise)\.js\?[^"'\s>]*\brender=(?!explicit\b)[^&"'\s>]+/i;
// The v3 sitekey may ONLY appear in the api.js render param (no widget div,
// no render() call, no config blob — the r18 Joko page's second essay form).
const V3_APIJS_SITEKEY_RE = /recaptcha\/api\.js\?[^"'\s>]*\brender=(?!explicit\b)([^&"'\s>]+)/i;
// v3 executes with an action bound to the token: grecaptcha.execute(key, {action: "..."}).
const V3_ACTION_RE = /grecaptcha\.execute\([^)]*?\{\s*action\s*:\s*['"]([^'"]+)['"]/i;
// r23: the ENTERPRISE flavor loads recaptcha/enterprise.js?render=<key> (and
// the page uses the grecaptcha.enterprise handle — measured live).
const ENTERPRISE_JS_SITEKEY_RE =
  /recaptcha\/enterprise\.js\?[^"'\s>]*\brender=(?!explicit\b)([^&"'\s>]+)/i;
// r23b: the RENDERED widget's iframe carries the sitekey as its k= parameter
// even when the served HTML exposes no other marker.
const IFRAME_K_SITEKEY_RE =
  /recaptcha\/api[^"'\s>]*\?[^\s"'>]*[?&]k=([A-Za-z0-9_-]{20,})/i;
// The enterprise handle marks the flavor regardless of which variant carried
// the sitekey (measured live: grecaptcha.enterprise.execute/ready/getPageId).
const ENTERPRISE_HANDLE_RE = /\bgrecaptcha\.enterprise\b|recaptcha\/enterprise\.js/i;

/** Extract the widget kind + sitekey from widget markup. Null when absent —
 * the CALLER records the no-widget verdict explicitly (never silent). */
export function extractCaptchaWidget(html: string): CaptchaWidget | null {
  const enterprise = ENTERPRISE_HANDLE_RE.test(html);
  const m = DATA_SITEKEY_RE.exec(html) ?? RENDER_SITEKEY_RE.exec(html) ?? CONFIG_SITEKEY_RE.exec(html);
  if (!m) {
    // No classic sitekey marker — a v3 page may still declare the sitekey
    // solely in the api.js/enterprise.js render param. That is a v3 widget
    // by definition.
    const v3 = V3_APIJS_SITEKEY_RE.exec(html) ?? ENTERPRISE_JS_SITEKEY_RE.exec(html);
    if (v3) {
      const action = V3_ACTION_RE.exec(html)?.[1];
      return {
        kind: 'recaptcha',
        sitekey: v3[1],
        recaptchaV3: true,
        action,
        enterprise: enterprise || undefined
      };
    }
    // r23b: the rendered widget's IFRAME carries the sitekey as its k=
    // parameter even when the served HTML exposes no other marker.
    const iframe = IFRAME_K_SITEKEY_RE.exec(html);
    if (iframe) {
      return {
        kind: 'recaptcha',
        sitekey: iframe[1],
        enterprise: enterprise || undefined
      };
    }
    return null;
  }
  const marker = html.slice(0, m.index);
  if (/cf-turnstile/i.test(m[0]) || /cf-turnstile/i.test(marker.slice(-200))) {
    return { kind: 'turnstile', sitekey: m[1] };
  }
  if (/h-captcha/i.test(m[0]) || /h-captcha/i.test(marker.slice(-200))) {
    return { kind: 'hcaptcha', sitekey: m[1] };
  }
  if (V3_RENDER_RE.test(html)) {
    const action = V3_ACTION_RE.exec(html)?.[1];
    return {
      kind: 'recaptcha',
      sitekey: m[1],
      recaptchaV3: true,
      action,
      enterprise: enterprise || undefined
    };
  }
  // The Ashby universal-key pattern: the config blob + the enterprise handle
  // is the MEASURED v3-enterprise shape (r19/r20 submitted version=v3 jobs).
  const v3ish = enterprise && CONFIG_SITEKEY_RE.test(html);
  return {
    kind: 'recaptcha',
    sitekey: m[1],
    recaptchaV3: v3ish || undefined,
    enterprise: enterprise || undefined
  };
}

/** ── Key redaction (hard rule) — re-exported from the shared registry ─── */

export { registerCaptchaSecret, redactCaptchaSecrets } from './captcha-secrets';

/** ── 2Captcha REST client (in.php/res.php JSON API) ───────────────────── */

export interface SolveOptions {
  apiKey: string;
  kind: CaptchaKind;
  sitekey: string;
  pageUrl: string;
  /** r18 (#434 gap 2): reCAPTCHA v3 job — submits version=v3 per 2Captcha's
   * API docs (a v3 job without it is rejected). */
  recaptchaV3?: boolean;
  /** v3 action (2Captcha default: verify). */
  action?: string;
  /** r19: v3 minimum score. 2Captcha's default is 0.4, but the docs note
   * scores above 0.3 are "almost impossible" — Ashby's universal key came
   * back ERROR_CAPTCHA_UNSOLVABLE at the default after ~162s. Default 0.3. */
  minScore?: number;
  /** r23: the ENTERPRISE flavor — flags the in.php job with enterprise=1
   * (2Captcha's enterprise parameter for both v2 and v3 reCAPTCHA). */
  enterprise?: boolean;
  /** Bounded deadline (240s default since r18). */
  deadlineMs?: number;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

const METHOD: Record<CaptchaKind, string> = {
  recaptcha: 'userrecaptcha',
  hcaptcha: 'hcaptcha',
  turnstile: 'turnstile'
};

/** Response textarea id per widget (token injection target). */
export function responseFieldId(kind: CaptchaKind): string {
  return kind === 'recaptcha'
    ? 'g-recaptcha-response'
    : kind === 'hcaptcha'
      ? 'h-captcha-response'
      : 'cf-turnstile-response';
}

/**
 * Submit the captcha to 2Captcha, poll until ready, resolve the token.
 * Rejects on ERROR_* responses or when the deadline passes.
 */
export async function solveCaptcha(opts: SolveOptions): Promise<string> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  // 240s default (r18 live): a recaptcha solve via 2Captcha routinely runs
  // 60-180s — the original 120s deadline timed out mid-solve on a live run.
  const deadline = Date.now() + (opts.deadlineMs ?? 240_000);
  const interval = opts.pollIntervalMs ?? 5_000;

  const params = new URLSearchParams({
    key: opts.apiKey,
    method: METHOD[opts.kind],
    [opts.kind === 'recaptcha' ? 'googlekey' : 'sitekey']: opts.sitekey,
    pageurl: opts.pageUrl,
    json: '1'
  });
  // r18 (#434 gap 2): 2Captcha's reCAPTCHA v3 job — version=v3 + action
  // (docs: https://2captcha.com/2captcha-api#recaptcha_v3). Without it the
  // worker rejects the job (~27s observed live on Ashby).
  if (opts.kind === 'recaptcha' && opts.recaptchaV3) {
    params.set('version', 'v3');
    params.set('action', opts.action?.trim() || 'verify');
    // r19: ERROR_CAPTCHA_UNSOLVABLE at the 0.4 default — the docs note
    // scores above 0.3 are "almost impossible"; send the working score.
    params.set('min_score', String(opts.minScore ?? 0.3));
  }
  // r23: the ENTERPRISE flavor — 2Captcha's in.php flags enterprise jobs with
  // enterprise=1 (both v2 and v3 reCAPTCHA; docs: 2captcha.com/2captcha-api).
  if (opts.kind === 'recaptcha' && opts.enterprise) {
    params.set('enterprise', '1');
  }
  const submitRes = (await (await fetchImpl(`https://2captcha.com/in.php?${params.toString()}`)).json()) as {
    status: number;
    request: string;
  };
  if (submitRes.status !== 1) {
    throw new Error(`2Captcha submit failed: ${submitRes.request}`);
  }

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    const pollParams = new URLSearchParams({
      key: opts.apiKey,
      action: 'get',
      id: submitRes.request,
      json: '1'
    });
    const poll = (await (
      await fetchImpl(`https://2captcha.com/res.php?${pollParams.toString()}`)
    ).json()) as { status: number; request: string };
    if (poll.status === 1) return poll.request;
    if (poll.request !== 'CAPCHA_NOT_READY') {
      throw new Error(`2Captcha poll failed: ${poll.request}`);
    }
  }
  throw new Error('2Captcha solve timed out before the deadline');
}

/** ── Token injection (best-effort, in-page) ───────────────────────────── */

/**
 * Fill the widget's response textarea and fire the page's success callback.
 * Best-effort: any page error resolves to false, never throws — the caller
 * falls back to the human pause path.
 */
export async function injectCaptchaToken(
  page: PageLike,
  kind: CaptchaKind,
  token: string
): Promise<boolean> {
  const fieldId = responseFieldId(kind);
  try {
    // Values passed as args — closures over outer scope don't serialize into
    // the page context.
    return (await page.evaluate(
      ({ fieldId, token }) => {
        const el = document.getElementById(fieldId) as HTMLTextAreaElement | null;
        if (!el) return false;
        el.value = token;
        // Fire the widget callback when present. Best-effort by design.
        const w = window as unknown as Record<string, unknown>;
        const widget =
          (w.___grecaptcha_cfg ?? w.hcaptcha ?? w.turnstile) as
            | { onSuccess?: unknown }
            | undefined;
        const cb = widget && typeof widget === 'object' ? widget.onSuccess : null;
        if (typeof cb === 'function') (cb as (t: string) => void)(token);
        return true;
      },
      { fieldId, token }
    )) as unknown as boolean;
  } catch {
    return false;
  }
}
