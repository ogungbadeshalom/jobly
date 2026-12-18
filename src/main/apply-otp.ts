/**
 * Issue #123 — apply-flow blockers, handled locally:
 *
 * Part A: OTP/verification codes sent by email during an application. The
 * user's existing IMAP connection (issue #114 stack) is polled; the code is
 * extracted locally and typed into the form. PRIVACY (hard rule from #114):
 * email content is fetched via the user's own mail connection, read locally,
 * and the extracted code is the ONLY thing that leaves this module — it goes
 * nowhere except into the form field. It is not logged, not stored, not sent
 * to any other endpoint. Email bodies/subjects/senders never appear in the
 * return values, activity details, or any IPC payload.
 *
 * Part B: CAPTCHA — detection only. Automated solving is deliberately NOT
 * implemented (ToS/compliance; research in PR). Detection pauses the run for
 * human-in-the-loop solving in the visible browser window.
 *
 * Pure, dependency-free: everything here takes its data via parameters so it
 * is testable without a mail server or a live page.
 */

/** Field shape mirrors form-collect's CollectedField / field-mapping's FormField. */
export interface OtpFieldShape {
  id: string;
  label: string;
  nameAttr: string;
  type: string;
  placeholder?: string;
  ariaLabel?: string;
  inputMode?: string;
  maxLength?: string;
}

/** Minimal message shape needed to find a code (a slice of FetchedMessage). */
export interface OtpMail {
  uid: number;
  from: string;
  subject: string;
  date: string;
  body: string;
}

export interface OtpHit {
  uid: number;
  /** The 4-8 digit code. The only OTP datum allowed to leave this module. */
  code: string;
}

export const OTP_TIMEOUT_MESSAGE = 'No verification code found — check your inbox manually';
export const CAPTCHA_PAUSE_MESSAGE =
  'CAPTCHA detected — solve it in the browser window, then continue';

/** Keywords that identify a verification-code input. Guarded so "postal
 * code"/"coupon code"/"area code" never match. */
const OTP_NAME_RE =
  /(?:\b|^)[_\- ]?(?:otp|one[\s_-]?time[\s_-]?(?:password|code)|verification[\s_-]?code|confirm(?:ation)?[\s_-]?code|email[\s_-]?code|security[\s_-]?code|pin[\s_-]?code|\d[\s_-]?digit[\s_-]?code)[_\- ]?(?:\b|$)/i;

/** Broader name-based signal (e.g. "email_verification", "otp_code"). */
const OTP_LOOSE_RE = /(?:otp|one[-_ ]?time|verif(?:y|ication)|security[-_ ]?code)/i;

/** Fields whose names CONTAIN "code"/"pin" but are not OTP. */
const OTP_FALSE_FRIEND_RE =
  /(?:postal|zip|promo|coupon|discount|area|country|dress|postal[-_ ]?code|postcode|promotion|referral|invite|access[-_ ]?grant)/i;

/**
 * Detect an OTP input among scraped form fields. Returns the field's id when
 * found, null otherwise. Heuristics only look at id/label/nameAttr — never
 * at page content beyond what the scraper already collected.
 */
export function detectOtpField(field: OtpFieldShape): string | null {
  if (field.type !== 'text' && field.type !== 'tel' && field.type !== 'number') return null;
  const id = `${field.id} ${field.nameAttr} ${field.label}`;
  if (OTP_FALSE_FRIEND_RE.test(id)) return null;
  if (OTP_NAME_RE.test(id)) return field.id;
  // PM supplement pt 1: placeholder / aria-label text carries the same hints.
  const hints = `${field.placeholder ?? ''} ${field.ariaLabel ?? ''}`;
  if (!OTP_FALSE_FRIEND_RE.test(hints) && OTP_NAME_RE.test(hints)) return field.id;
  // PM supplement pt 1: numeric-keypad input with an OTP-length cap
  // (inputmode="numeric" + maxlength 4-8) — the classic 6-digit code box.
  if (
    field.inputMode === 'numeric' &&
    field.maxLength &&
    /^(4|5|6|7|8)$/.test(field.maxLength)
  ) {
    return field.id;
  }
  // Loose signal: e.g. nameAttr "email_verification" with a generic label, or
  // a numeric-looking input name. Requires a non-generic id/name (not "f1").
  const named = `${field.id} ${field.nameAttr}`;
  if (OTP_LOOSE_RE.test(named) && !/^(field|css|f)?_?\d+$/i.test(field.id)) return field.id;
  return null;
}

/** True for button/link text that triggers the code email. */
export function isSendCodeControl(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return /(?:send|get|resend|request)[\s_-]?(?:a)?[\s_-]?(?:verification|one[-_ ]?time|otp|confirmation|email)?[\s_-]*(?:code|otp|password)?/i.test(
    t
  ) && /code|otp|password/i.test(t);
}

/**
 * Extract a 4-8 digit code from message text. Keyword-anchored lines win
 * ("your code is 123456"); a standalone 4-8 digit run is the fallback.
 * Groups of digits with separators (993 112) are joined. Runs longer than 8
 * digits (order numbers, phone digits) are rejected.
 */
export function extractOtpCode(text: string): string | null {
  if (!text) return null;
  // Join digit groups of 3-4 separated by single spaces/hyphens (993 112).
  const joined = text.replace(/(?<!\d)(\d{3,4})[ -](\d{3,4})(?!\d)/g, '$1$2');
  const KW =
    /(?:code|otp|password|pin|passcode)\D{0,20}?(\d{4,8})(?!\d)/i;
  const kw = joined.match(KW);
  if (kw) return kw[1];
  // Fallback: a standalone 4-8 digit run on its own.
  const bare = joined.match(/(?<![\d])(\d{4,8})(?![\d])/);
  return bare ? bare[1] : null;
}

/**
 * Pick the newest message within `withinMs` of `now` whose subject+body
 * yields a code. When `senderHint` is given (e.g. the ATS domain), only
 * messages whose From matches count; without a hint all senders are
 * considered (the recency window already limits false positives).
 */
export function findLatestOtp(
  messages: OtpMail[],
  opts: { now?: number; withinMs?: number; senderHint?: string } = {}
): OtpHit | null {
  const now = opts.now ?? Date.now();
  const withinMs = opts.withinMs ?? 5 * 60_000;
  const hint = opts.senderHint?.toLowerCase();
  let best: OtpHit | null = null;
  let bestDate = -Infinity;
  for (const m of messages) {
    if (hint) {
      const from = m.from.toLowerCase();
      if (!from.includes(hint)) continue;
    }
    const ts = parseDate(m.date);
    if (!Number.isFinite(ts)) continue;
    if (now - ts > withinMs || ts > now + 60_000) continue;
    const code = extractOtpCode(`${m.subject} ${m.body}`);
    if (!code) continue;
    if (ts > bestDate) {
      bestDate = ts;
      best = { uid: m.uid, code };
    }
  }
  return best;
}

function parseDate(d: string): number {
  if (/^\d+$/.test(d)) return Number(d);
  const t = Date.parse(d);
  return Number.isNaN(t) ? NaN : t;
}

/** Result of polling. On success ONLY { ok: true, code } — never the message. */
export type OtpPollResult = { ok: true; code: string } | { ok: false; reason: string };

export interface PollForOtpDeps {
  /** Fetch recent messages via the user's IMAP connection (issue #114 stack). */
  fetchMessages: () => Promise<OtpMail[]>;
}

export interface PollForOtpOpts {
  /** Total wait before giving up. Default ~2 min (issue spec). */
  timeoutMs?: number;
  /** Poll cadence. Default 5s. */
  intervalMs?: number;
  /** Test seam. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Restrict matching to this sender (e.g. the ATS host). */
  senderHint?: string;
}

const DEFAULT_TIMEOUT_MS = 2 * 60_000;
const DEFAULT_INTERVAL_MS = 5_000;

/**
 * Poll the inbox for an OTP code until one arrives or the timeout hits.
 * On timeout the reason is the user-facing OTP_TIMEOUT_MESSAGE — nothing
 * about the emails seen is included.
 */
export async function pollForOtp(
  deps: PollForOtpDeps,
  opts: PollForOtpOpts = {}
): Promise<OtpPollResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = (opts.now ?? Date.now)();
  for (;;) {
    let messages: OtpMail[] = [];
    try {
      messages = await deps.fetchMessages();
    } catch {
      // A poll error is not fatal — the next tick retries.
      messages = [];
    }
    const hit = findLatestOtp(messages, {
      now: (opts.now ?? Date.now)(),
      withinMs: 5 * 60_000,
      senderHint: opts.senderHint
    });
    if (hit) return { ok: true, code: hit.code };
    const elapsed = (opts.now ?? Date.now)() - started;
    if (elapsed >= timeoutMs) return { ok: false, reason: OTP_TIMEOUT_MESSAGE };
    await sleep(Math.min(intervalMs, Math.max(0, timeoutMs - elapsed)));
  }
}

// ── Part B: CAPTCHA detection (pause for human solving) ─────────────────────

/**
 * Detect captcha response fields among scraped fields (iCIMS renders
 * h-captcha-response as a hidden textarea — seen live in the #109 probe).
 */
export function detectCaptchaField(field: OtpFieldShape): boolean {
  return /(?:h-?captcha|g-?recaptcha|recaptcha|turnstile|captcha)[-_ ]?response/i.test(
    `${field.id} ${field.nameAttr} ${field.label}`
  );
}

/** Detect captcha widget markup in page HTML (iframes/scripts/containers). */
export function detectCaptchaInHtml(html: string): boolean {
  return /(?:h-?captcha\.com|hcaptcha\.com|recaptcha(?:\/|\.|aptcha)|g-recaptcha|turnstile|cf-turnstile)/i.test(
    html
  );
}
