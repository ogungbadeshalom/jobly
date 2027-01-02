/**
 * Issue #109 — APPLY-HOP navigation.
 *
 * Every pool ATS posting URL is a landing page; the application form is 1-2
 * clicks deeper (Workday: landing → Apply → "Apply manually" → wizard;
 * ADP: landing → Apply button; iCIMS: Apply link inside
 * #icims_content_iframe). apply-agent used to navigate once and wait 30s
 * for a <form> that would never appear.
 *
 * Pure DOM: findApplyCandidate(doc) returns the best Apply-type control;
 * the caller (apply-agent) clicks it via Playwright, then re-runs
 * waitForFormReady. Chat narration stays banned — hops are reported only
 * through the agent's onActivity feed (issue #102/#106 contract).
 */

/** Max Apply clicks per job. Workday needs exactly two (Apply → Apply manually). */
export const MAX_APPLY_HOPS = 2;

/**
 * Issue #551 (workday anatomy, qa-evidence/jl551): the wd12 guest wizard
 * mounts on its OWN clock — the /apply/applyManually route spins ~12-15s
 * before the form renders. The OPENING budget may already be spent by the
 * hop sequence + the late Start-Your-Application modal, so waitForFormReady
 * would fail instantly with "didn't load a form" (r47's Workday verdict).
 * After a SUCCESSFUL guest/continue click the deadline extends to at least
 * now + this budget. Never shortens a still-future deadline.
 */
export const CONTINUE_MOUNT_BUDGET_MS = 45_000;

export function extendDeadlineAfterContinue(deadlineAt: number, now: number): number {
  return Math.max(deadlineAt, now + CONTINUE_MOUNT_BUDGET_MS);
}

/**
 * Issue #512A — a cookie/consent banner that masks the Apply control and the
 * form. Pure matcher: picks the first element that is a consent-wall dismiss
 * control. Scope-limited so a Save/Log in button is never treated as a wall.
 */
export function findConsentDismissButton(doc: {
  querySelectorAll: (sel: string) => ArrayLike<Element>;
}): HTMLElement | null {
  // Fully self-contained (no module-scope closures) so the source survives
  // Playwright's page.evaluate serialization (driver.dismissConsentWall).
  const texts = [
    /^(got it|ok|okay|i accept|accept|accept cookies|accept all|accept all cookies|accept and close|agree|allow|allow all|decline|reject|reject all)([!.])?$/i,
    /^manage consent$/i
  ];
  const bannerCls = /onetrust|cookie|consent|privacy-banner|gdpr/i;
  const els = Array.from(
    doc.querySelectorAll('button, a, [role="button"], [aria-label]')
  ) as Element[];
  for (const el of els) {
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    const cls = `${el.className ?? ''} ${el.id}`;
    // OneTrust close handlers or a banner-scoped accept/close control.
    const inBanner = typeof el.className === 'string' ? bannerCls.test(cls) : false;
    if (inBanner && (/^(close|x|accept)$/i.test(text) || /onetrust-close/i.test(cls))) {
      return el as HTMLElement;
    }
    if (texts.some((re) => re.test(text) || re.test(aria))) {
      return el as HTMLElement;
    }
  }
  return null;
}

/**
 * Issue #512B — Workday "sign-in-or-continue" interstitial. After Apply, the
 * wizard pauses on a verify-you sheet offering Sign in vs a guest/continue
 * path. Return the guest/continue control, NEVER a Sign-in one; null when only
 * a sign-in path exists.
 */
export function findContinueCandidate(doc: {
  querySelectorAll: (sel: string) => ArrayLike<Element>;
}): ApplyCandidate | null {
  const els = Array.from(
    doc.querySelectorAll('a, button, [role="button"], input[type="button"], input[type="submit"]')
  ) as Element[];
  for (const el of els) {
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    const dataAuto = el.getAttribute('data-automation-id') ?? '';
    const cls = `${el.id} ${el.className ?? ''}`;
    const label = `${text} ${aria}`;
    // A sign-in path is never a continue candidate.
    if (/sign\s*in|log\s*in|login/i.test(label)) continue;
    const isContinue =
      /continue without an account|continue as guest|apply without|start your application|apply manually|^continue\b|^continue as guest\b|^apply now\b/i.test(label) ||
      /^(guest|continue)$/i.test(cls) ||
      /\bcontinue\b|\bguest\b/i.test(dataAuto);
    if (!isContinue) continue;
    const href = (el.getAttribute('href') ?? '').trim();
    const selector = el.id
      ? `#${cssPathEscape(el.id)}`
      : href
        ? `a[href="${href.replace(/"/g, '\\"')}"]`
        : el.getAttribute('data-automation-id')
          ? `[data-automation-id="${el.getAttribute('data-automation-id')}"]`
          : `text="${text}"`;
    return { text: text || aria, href, selector };
  }
  return null;
}

/** One findable Apply candidate. */
export interface ApplyCandidate {
  /** Human label (trimmed). */
  text: string;
  /** href when the candidate is an <a>, else ''. */
  href: string;
  /** Playwright-usable selector that resolves to exactly this element. */
  selector: string;
}

/**
 * Does an element look like an Apply control? Heuristics, in strength order:
 *  1. href matches /apply|applyUrl/ (strongest signal — Workday, iCIMS, ADP)
 *  2. visible text matches /^\s*(apply|apply now|apply manually|start your application|apply for this job)\b/i
 *  3. accessible name matches apply (Greenhouse job-boards: <button type="button" aria-label="Apply"> — often icon-only or with a styled span)
 *  4. a data-automation-id/apply-token marker (Workday's ApplyButton) — r26:
 *     TIGHTENED to control-identity markers only; the old loose
 *     "attrs contain apply + short text" rule false-matched unrelated
 *     controls (Workato: 'Applying for German Citizenship').
 */
export function looksLikeApplyControl(el: Element): boolean {
  const tag = el.tagName;
  const isDivButton =
    el.getAttribute('role') === 'button' || el.getAttribute('role') === 'link';
  if (!isDivButton && tag !== 'A' && tag !== 'BUTTON' && tag !== 'INPUT') return false;
  if (tag === 'INPUT') {
    const t = (el.getAttribute('type') ?? '').toLowerCase();
    if (t !== 'button' && t !== 'submit') return false;
  }
  const href = (el.getAttribute('href') ?? '').toLowerCase();
  // Tighten the href rule to a delimited apply TOKEN (not "applying-...",
  // e.g. arbeitnow's "https://www.arbeitnow.com/blog/applying-for-german-...").
  if (href && /(?:^|[\/?&=.#-])apply(?=[\/?&=#]|$)|applyurl/i.test(href)) return true;
  const text = (el.textContent ?? '').trim();
  if (/^apply\b|^apply now\b|^apply manually\b|^start your application\b/i.test(text)) return true;
  // Greenhouse job-boards (canary-1): aria-label="Apply" — the control is
  // often icon-only or wraps a styled span, so the text match alone misses.
  const aria = (el.getAttribute('aria-label') ?? '').trim();
  if (/^apply\b/i.test(aria)) return true;
  // r26: control-identity markers only — data-automation-id (Workday), or an
  // apply TOKEN in the id/class (apply-btn, btn--apply, ApplyButton).
  const dataAuto = el.getAttribute('data-automation-id') ?? '';
  if (/apply/i.test(dataAuto)) return true;
  const tokens = `${el.id} ${el.className}`;
  return /\bapply\b|apply[-_]?btn|btn[-_]?apply/i.test(tokens);
}

/** Build a Playwright-usable selector for one candidate element. */
export function applyCandidateToSelector(c: ApplyCandidate): string {
  return c.selector;
}

/**
 * Find the best Apply candidate in one document (page document or an
 * iframe's document — the caller iterates frames; iCIMS's Apply lives in
 * #icims_content_iframe). Preference: href match > text match > attr match.
 * Returns null when the page has no apply-type control.
 *
 * Canary-1 (#463) board-root fallback: a Greenhouse job-boards ROOT page has
 * NO Apply control — only job links (`/jobs/<numeric id>`). When nothing
 * else matches, the first such job link is surfaced as the candidate: the
 * hop navigates to the job, whose own page carries the real Apply control.
 */
export function findApplyCandidate(doc: {
  querySelectorAll: (sel: string) => ArrayLike<Element>;
}): ApplyCandidate | null {
  const candidates = Array.from(
    doc.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"]')
  );
  let hrefHit: ApplyCandidate | null = null;
  let textHit: ApplyCandidate | null = null;
  let attrHit: ApplyCandidate | null = null;
  let jobLinkHit: ApplyCandidate | null = null;
  for (const el of candidates) {
    if (!looksLikeApplyControl(el)) continue;
    const text = (el.textContent ?? '').trim();
    const href = (el.getAttribute('href') ?? '').trim();
    // Playwright-usable selector, most specific that still resolves uniquely
    // enough to click: id → href → EXACT text. r26 (Workato): a bare
    // `text=Apply` is a SUBSTRING match — the click landed on the first
    // element merely CONTAINING "Apply" ('Applying for German Citizenship').
    // The quoted form is an exact-text match.
    const selector =
      el.id
        ? `#${cssPathEscape(el.id)}`
        : href
          ? `a[href="${href.replace(/"/g, '\\"')}"]`
          : `text="${text}"`;
    const c: ApplyCandidate = { text, href, selector };
    if (href && /(?:^|[\/?&=.#-])apply(?=[\/?&=#]|$)|applyurl/i.test(href) && !hrefHit) hrefHit = c;
    else if (/^apply\b|^apply now\b|^apply manually\b|^start your application\b/i.test(text) && !textHit) textHit = c;
    else if (!attrHit) attrHit = c;
  }
  if (hrefHit ?? textHit ?? attrHit) return hrefHit ?? textHit ?? attrHit;
  // Issue #512C — job-board outbound application link (Arbeitnow et al.). A
  // board page's real apply affordance is an EXTERNAL link to the employer's
  // ATS (e.g. https://<employer>/careers/...). When no in-page Apply control
  // matched, prefer a same-label outbound application link over any in-page
  // content link (blog/about) so the driver follows Apply to the ATS instead
  // of wandering to an article (#510: arbeitnow landed on a blog post).
  const outboundApply = Array.from(doc.querySelectorAll('a')).find((a) => {
    const href = (a.getAttribute('href') ?? '').trim();
    const text = (a.textContent ?? '').trim();
    if (!href || !/^https?:\/\//i.test(href)) return false;
    if (!/apply|start your application|job\s+application|careers|workable|greenhouse|lever|bamboohr/i.test(href)) return false;
    return /^apply\b|apply now|start your application/i.test(text);
  });
  if (outboundApply) {
    const href = (outboundApply.getAttribute('href') ?? '').trim();
    const text = (outboundApply.textContent ?? '').trim();
    return {
      text: text || href,
      href,
      selector: `a[href="${href.replace(/"/g, '\\"')}"]`
    };
  }
  // Canary-1 board-root fallback: a Greenhouse job link (/jobs/<numeric id>)
  // navigates to the page that carries the real Apply control.
  const jobLink = Array.from(doc.querySelectorAll('a[href*="/jobs/"]')).find((a) => {
    const href = a.getAttribute('href') ?? '';
    return /\/jobs\/\d/i.test(href);
  });
  if (jobLink) {
    const href = (jobLink.getAttribute('href') ?? '').trim();
    const text = (jobLink.textContent ?? '').trim();
    return {
      text: text || href,
      href,
      selector: `a[href="${href.replace(/"/g, '\\"')}"]`
    };
  }
  return null;
}

/** CSS ident/string escape usable in Node (CSS.escape is browser-only). */
function cssPathEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
}

/**
 * Issue #431 — the per-hop decision of the APPLY-HOP loop, extracted pure so
 * the wrong-form rule is testable. The rule: a plausible Apply control
 * OUTRANKS whatever form the page scrapes (job boards embed newsletter/
 * search/login forms that scrape fine but are not applications — r16 filled
 * arbeitnow's newsletter box instead of following Apply Now). A form is
 * accepted only when no Apply-type control exists, or when the same control
 * was already clicked and the page did not advance (an anchor-style Apply
 * that reveals the form it points at).
 *
 * @param input.form      the current page's scrape verdict (null = not probed)
 * @param input.candidate the Apply control found on the page (null = none)
 * @param input.seenKeys  candidate keys already clicked this page-sequence
 */
export type ApplyHopDecision =
  | { action: 'click'; key: string }
  | { action: 'accept' }
  | { action: 'stop' };

export function nextApplyHopAction(input: {
  form: { ok: boolean } | null;
  candidate: { key: string } | null;
  seenKeys: Set<string>;
}): ApplyHopDecision {
  const { form, candidate, seenKeys } = input;
  if (!candidate) {
    return form?.ok ? { action: 'accept' } : { action: 'stop' };
  }
  if (seenKeys.has(candidate.key)) {
    // Already clicked this exact control and the page still shows it — the
    // page did not advance. Accept the present form (or give up hopping).
    return form?.ok ? { action: 'accept' } : { action: 'stop' };
  }
  return { action: 'click', key: candidate.key };
}

/**
 * Item 3 — Workday breakage probe: did the FRAME SET change across a hop?
 * Workday's wizard can move into/out of an iframe between pages; locators
 * cached against the old frame context die silently. A different frame
 * count OR any reordered/replaced frame url is a switch.
 */
export interface FrameSnapshot {
  count: number;
  urls: string[];
}

export function detectIframeSwitch(before: FrameSnapshot, after: FrameSnapshot): boolean {
  if (before.count !== after.count) return true;
  return before.urls.some((url, i) => url !== after.urls[i]);
}

/**
 * Issue #558 §3 (PR-5) — REDIRECT REPAIR.
 *
 * `isBoardBounce`: did the apply navigation land OFF the job's board origin?
 * Greenhouse/Lever/SmartRecruiters/Ashby postings carry their application form
 * on the SAME board host; landing on a different origin (a blog, a careers
 * portal, an error page) means the apply URL bounced and the form never
 * rendered on the intended page.
 */
export function isBoardBounce(fromUrl: string, landedUrl: string): boolean {
  const host = (u: string): string => {
    try {
      return new URL(u).host;
    } catch {
      return '';
    }
  };
  const from = host(fromUrl);
  if (!from) return false;
  return host(landedUrl) !== from;
}

/**
 * `boardApplyRebuild` — one canonical-form rebuild from a board job URL, per
 * the public board API conventions:
 *  - Ashby posting-api: the application form lives on `forms.ashbyhq.com`
 *    (the posting link resolves there); rebuild `jobs.ashbyhq.com/<org>/<id>`
 *    -> `https://forms.ashbyhq.com/<org>/<id>`.
 *  - Greenhouse / Lever / SmartRecruiters: the form IS on the board host; the
 *    canonical URL is returned unchanged (a redirected landing is rebuilt
 *    back onto the board). Non-board sources return null (no rebuild).
 */
export function boardApplyRebuild(input: {
  source: string;
  url: string;
}): string | null {
  const src = String(input.source || '').toLowerCase();
  const u = String(input.url || '');
  // Ashby: jobs.ashbyhq.com/<org>/<id>(/application) -> forms.ashbyhq.com/<org>/<id>
  if (/ashby/i.test(src) && /jobs\.ashbyhq\.com\//i.test(u)) {
    const clean = u
      .replace(/^https?:\/\//i, '')
      .replace(/\/(application|apply)(\/?)$/i, '');
    const slash = clean.indexOf('/');
    if (slash > 0) {
      const orgAndId = clean.slice(slash + 1).replace(/\/+$/, '');
      return `https://forms.ashbyhq.com/${orgAndId}`;
    }
  }
  // Greenhouse / Lever / SmartRecruiters: form on the same board host.
  if (/greenhouse|lever|smartrecruiters/i.test(src)) {
    return u.replace(/\/+$/, '');
  }
  return null;
}
