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
  /** r31 (r21-diag #434): a VISIBLE CHECKBOX widget — the anchor iframe
   * (recaptcha/enterprise/anchor or recaptcha/api2/anchor) rendered in the
   * page. A checkbox widget must NEVER get the score-based v3 job: the
   * workers return ERROR_CAPTCHA_UNSOLVABLE for the class mismatch (measured
   * r19/r20/r21-diag, ~157-180s per wasted attempt). The job is the
   * enterprise checkbox class (enterprise=1, pageurl = the form url, the
   * sitekey) — never version=v3. */
  checkbox?: boolean;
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
// r31: the ENTERPRISE flavor binds through the enterprise handle —
// grecaptcha.enterprise.execute(key, {action: "..."}).
const V3_ACTION_RE =
  /grecaptcha(?:\.enterprise)?\.execute\([^)]*?\{\s*action\s*:\s*['"]([^'"]+)['"]/i;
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
// r31 (r21-diag #434): a RENDERED anchor iframe marks the VISIBLE CHECKBOX
// widget — the enterprise flavor renders it through
// recaptcha/enterprise/anchor (measured live on the Joko/Ashby form:
// www.recaptcha.net/recaptcha/enterprise/anchor?ar=1&k=<sitekey> at 256×60
// + the bframe challenge); the classic v2 checkbox renders through
// recaptcha/api2/anchor. Either host — www.google.com or www.recaptcha.net —
// carries the same k= sitekey. The anchor appears only when the widget
// actually renders (Ashby renders LAZILY at submit time), so its presence is
// positive class evidence, not an inference.
const ANCHOR_CHECKBOX_RE =
  /recaptcha\/(?:enterprise|api2?)\/anchor\?[^"'\s>]*[?&]k=([A-Za-z0-9_-]{20,})/i;
// r31: positive SCORE evidence — a min_score/score threshold config marks the
// score-based v3 widget class (with an execute action, the other marker).
const MIN_SCORE_RE = /\bmin_score["']?\s*[:=]\s*["']?[\d.]+/i;
// Issue #508 (QA r44, live cbs APAC / Recruitee): Recruitee-class forms render
// the hCaptcha checkbox as a SITEKEY-LESS ENCLAVE iframe — the host page's
// HTML carries NO sitekey of any flavor (no data-sitekey, no render call, no
// config blob, no k= parameter; the sitekey lives inside the cross-origin
// frame, unreachable). The widget identifies itself by its DOM/iframe
// signature: the checkbox/challenge iframe's TITLE ("Widget containing
// checkbox for hCaptcha security challenge" — the exact r44 marker) and the
// hcaptcha.com frame url pattern (the api.js loader + the frame html on
// newassets.hcaptcha.com). The anchor iframe pattern alone is NOT enough —
// the loader script tag is excluded so an inert <script src=...hcaptcha...>
// without a rendered widget never classifies (a page can load api.js and
// never render). The ENCLAVE marker requires the rendered iframe.
const HCAPTCHA_ENCLAVE_RE =
  /<iframe[^>]+title="[^"]*hCaptcha security challenge[^"]*"|<iframe[^>]+src="[^"]*hcaptcha\.com\/captcha\/v1\/[^"]*"[^>]*>/i;

/** Extract the widget kind + sitekey from widget markup. Null when absent —
 * the CALLER records the no-widget verdict explicitly (never silent).
 *
 * r31 (r21-diag #434) widget-CLASS rules:
 *  - a RENDERED anchor iframe (recaptcha/enterprise/anchor or
 *    recaptcha/api2/anchor) = a VISIBLE CHECKBOX widget — `checkbox: true`,
 *    never the v3 score job;
 *  - a score-based config (an execute action or a min_score config, no
 *    anchor) = v3 — the existing score job;
 *  - the ENTERPRISE flavor with NEITHER marker (the config blob alone —
 *    Ashby at fill time, before the lazy render) = class UNDETERMINED
 *    (`recaptchaV3` absent): the old `enterprise + config ⇒ v3` inference
 *    is exactly the bug that sent the score job to the checkbox widget.
 *    The submit-flow extraction re-classifies once the widget renders. */
export function extractCaptchaWidget(html: string): CaptchaWidget | null {
  const enterprise = ENTERPRISE_HANDLE_RE.test(html);
  const anchorK = ANCHOR_CHECKBOX_RE.exec(html);
  const checkbox = !!anchorK;
  const m =
    DATA_SITEKEY_RE.exec(html) ??
    RENDER_SITEKEY_RE.exec(html) ??
    CONFIG_SITEKEY_RE.exec(html) ??
    anchorK;
  if (!m) {
    // No classic sitekey marker — a v3 page may still declare the sitekey
    // solely in the api.js/enterprise.js render param.
    const v3 = V3_APIJS_SITEKEY_RE.exec(html) ?? ENTERPRISE_JS_SITEKEY_RE.exec(html);
    if (v3) {
      const action = V3_ACTION_RE.exec(html)?.[1];
      if (checkbox) {
        // The anchor outranks the render param — the RENDERED widget is the
        // checkbox; the render param merely loaded the script.
        return {
          kind: 'recaptcha',
          sitekey: anchorK![1],
          checkbox: true,
          enterprise: enterprise || undefined
        };
      }
      // r31: for the ENTERPRISE flavor a render param alone is NOT score
      // evidence — Ashby loads enterprise.js?render= AND renders a checkbox
      // (lazily). v3 needs positive score evidence; otherwise the class
      // stays undetermined and the submit-flow extraction resolves it.
      const scoreEvidence = !!action || MIN_SCORE_RE.test(html);
      return {
        kind: 'recaptcha',
        sitekey: v3[1],
        recaptchaV3: enterprise ? (scoreEvidence ? true : undefined) : true,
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
        checkbox: checkbox || undefined,
        enterprise: enterprise || undefined
      };
    }
    // Issue #508 (QA r44): the SITEKEY-LESS hCaptcha checkbox ENCLAVE — the
    // rendered hcaptcha iframe (title "Widget containing checkbox for hCaptcha
    // security challenge" on the measured Recruitee form) with no sitekey
    // reachable in the host HTML. Classify as hCaptcha so the pipeline routes
    // to the hCaptcha solver (the HCaptchaClassification flow needs NO
    // sitekey); the empty sitekey marks the enclave — the 2Captcha leg cannot
    // build an hCaptcha job without one, so the chain's local solver is the
    // solving path and an unsolved enclave is the "hCaptcha token not
    // obtained" skip (never a tokenless click).
    if (HCAPTCHA_ENCLAVE_RE.test(html)) {
      return { kind: 'hcaptcha', sitekey: '', checkbox: true };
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
  if (checkbox) {
    // The anchor's k= outranks the classic marker — the anchor is the
    // RENDERED widget (both carry the same key on the measured page).
    return {
      kind: 'recaptcha',
      sitekey: anchorK![1],
      checkbox: true,
      enterprise: enterprise || undefined
    };
  }
  if (!enterprise && V3_RENDER_RE.test(html)) {
    const action = V3_ACTION_RE.exec(html)?.[1];
    return {
      kind: 'recaptcha',
      sitekey: m[1],
      recaptchaV3: true,
      action,
      enterprise: undefined
    };
  }
  // The config-blob path. r31: enterprise + config blob alone is NOT v3 —
  // v3 needs positive score evidence (an execute action or a min_score
  // config). Without either, the class is UNDETERMINED (recaptchaV3 absent)
  // and the submit-flow extraction resolves it once the widget renders.
  const action = V3_ACTION_RE.exec(html)?.[1];
  const scoreEvidence = !!action || MIN_SCORE_RE.test(html);
  return {
    kind: 'recaptcha',
    sitekey: m[1],
    recaptchaV3: enterprise ? (scoreEvidence ? true : undefined) : V3_RENDER_RE.test(html) || undefined,
    action,
    checkbox: undefined,
    enterprise: enterprise || undefined
  };
}

/**
 * Issue #508: whether the widget is the SITEKEY-LESS hCaptcha enclave (the
 * empty sitekey + the hcaptcha kind). The 2Captcha hCaptcha job cannot be
 * built without a sitekey — an enclave is solved via the self-hosted
 * HCaptchaClassification flow or skipped with "hCaptcha token not obtained";
 * the submit gate must NEVER let a tokenless click through for it.
 */
export function isSitekeylessHCaptchaEnclave(widget: CaptchaWidget | null | undefined): boolean {
  return !!widget && widget.kind === 'hcaptcha' && widget.sitekey.trim() === '';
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
  /** r31 (r21-diag #434): the widget is a VISIBLE CHECKBOX — hard-refuses
   * the score job. When set, version=v3/action/min_score are NEVER sent
   * even if a caller mistakenly passes recaptchaV3 (the class mismatch that
   * burned 157-180s per attempt on ERROR_CAPTCHA_UNSOLVABLE). */
  checkbox?: boolean;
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
 * r32 (r25b #434): the per-ATS job-class override TABLE — data, like the
 * ats-resolver selector maps; new ATS flavors are added as data entries, not
 * code. The r21diag CDP measurement proved the widget class is PER-SITE
 * CONSTANT (Ashby forms are ALWAYS the enterprise checkbox — the 256×60
 * anchor iframe + the grecaptcha.enterprise API), but some render variants
 * expose NO class evidence in the DOM (no anchor marker, no action/min_score)
 * where the render-evidence detection honestly refuses to guess (r25b: the
 * click went out tokenless, the row unknown-submit). A known-ATS entry PINS
 * the job class, bypassing that refusal. Flavors with no entry keep the
 * honest no-guess refusal — the render-evidence detection stays the fallback.
 */
export const ATS_CAPTCHA_CLASS_OVERRIDES: Record<
  string,
  Pick<CaptchaWidget, 'kind' | 'recaptchaV3' | 'checkbox' | 'enterprise'>
> = {
  // r21diag measured live on the Joko/Ashby form: the widget is always the
  // VISIBLE ENTERPRISE CHECKBOX — the job is enterprise=1 (userrecaptcha +
  // googlekey + pageurl = the form url), NEVER the score-based v3 job.
  ashby: { kind: 'recaptcha', checkbox: true, enterprise: true }
};

/**
 * Issue #558 §3 (PR-4) — an HONEST captcha skip reason. On any captcha/OTP
 * failure the skip must name HOST + SITEKEY + ACTION so an operator / the
 * analytics axis sees which captcha on which site was skipped — never a bare
 * "unsolvable". A real cause is always present (never fabricate).
 */
export function formatCaptchaSkipReason(input: {
  host: string;
  widget: { kind: string; sitekey?: string; action?: string } | null;
  cause: string;
}): string {
  const host = input.host
    ? String(input.host).replace(/^https?:\/\//, '').split('/')[0]
    : 'unknown-host';
  const sitekey = input.widget?.sitekey ? `, sitekey=${input.widget.sitekey}` : '';
  const action = input.widget?.action ? `, action=${input.widget.action}` : '';
  return `captcha: ${host}${sitekey}${action} — ${input.cause || 'unsolvable'}`;
}

/**
 * r32: whether the widget's response field already holds a token on the LIVE
 * page. The solve is skipped when one sits there — a fill-time solve must
 * not be repeated at submit time (the second 2Captcha job would stall the
 * submit 60-180s and pay twice for the same widget). A fresh page / re-drive
 * starts empty and re-solves normally. Best-effort: any page error resolves
 * to false (the solve proceeds).
 */
export async function hasInjectedCaptchaToken(page: PageLike, kind: CaptchaKind): Promise<boolean> {
  try {
    return (await page.evaluate((fieldId: string) => {
      const el = document.getElementById(fieldId) as HTMLTextAreaElement | null;
      return !!el && el.value.trim() !== '';
    }, responseFieldId(kind))) as unknown as boolean;
  } catch {
    return false;
  }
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
  // r31 (r21-diag #434): NEVER for a checkbox widget — the score job for a
  // checkbox is the measured class mismatch (ERROR_CAPTCHA_UNSOLVABLE).
  if (opts.kind === 'recaptcha' && opts.recaptchaV3 && !opts.checkbox) {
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
