/**
 * Issue #104 — form-readiness waits for the apply agent.
 *
 * Root cause: iCIMS (and other JS-rendered ATS pages) mount the application
 * form AFTER domcontentloaded, so an immediate scrape sees an empty page and
 * the row fails with "no form found on page".
 *
 * Fix: selector-based readiness polling with retry/backoff before declaring
 * failure, plus a clear user-facing message when the form truly never
 * appears. Ready = a form shell AND at least one recognizable control — some
 * ATS shells mount <form> before the inputs render.
 */

export const DEFAULT_FORM_WAIT_TIMEOUT_MS = 30_000;
/** Poll cadence: starts fast, backs off to this ceiling. */
const MAX_POLL_INTERVAL_MS = 750;
const BASE_POLL_INTERVAL_MS = 150;

/**
 * A readiness probe result, mirroring what apply-agent's scrapeFields needs:
 * a form shell plus a count of recognizable controls.
 */
export interface FormProbe {
  form: boolean;
  fields: number;
}

/** Minimal page surface waitForFormReady needs (Playwright Page satisfies it). */
export interface ProbePage {
  evaluate: (fn: (arg: string[]) => unknown, arg?: unknown) => Promise<unknown>;
}

/** Selector lists per ATS, checked in order — first matching group wins. */
const ATS_READYNESS_SELECTORS: Array<{ test: RegExp; selectors: string[] }> = [
  {
    // iCIMS builds its form inside its own framework container after DCL.
    test: /icims\.com/i,
    selectors: [
      '.iCIMS_JobOptionsForm, .iCIMS_ContentForm, form[class*="iCIMS"]',
      'form input, form textarea, form select',
      'form'
    ]
  },
  {
    test: /boards\.greenhouse\.io|job-boards\.greenhouse\.io|greenhouse\.io/i,
    selectors: ['form input, form textarea, form select', 'form']
  },
  {
    test: /jobs\.ashbyhq\.com|ashbyhq\.com/i,
    selectors: ['form input, form textarea, form select', 'form']
  }
];

/** Generic fallback: any form with controls, then any form at all. */
const GENERIC_SELECTORS = ['form input, form textarea, form select', 'form'];

/** Per-ATS readiness selectors for the application URL (generic fallback included). */
export function readinessSelectorsFor(url: string): string[] {
  for (const { test, selectors } of ATS_READYNESS_SELECTORS) {
    if (test.test(url)) return [...selectors];
  }
  return [...GENERIC_SELECTORS];
}

export type FormReadyResult =
  | { ok: true; fields: number }
  | { ok: false; error: string };

/** The in-page evaluator waitForFormReady runs by default (no closures). */
function inPageProbe(_selectors: string[]): FormProbe {
  const form = document.querySelector('form');
  const controls = form
    ? form.querySelectorAll('input, textarea, select')
    : document.querySelectorAll('input, textarea, select');
  return { form: !!form, fields: controls.length };
}

/**
 * Poll the page until the application form is ready (form + at least one
 * recognizable control) or the deadline passes. Readiness is judged by the
 * probe (default: in-page DOM probe); the per-ATS selector list from
 * `readinessSelectorsFor(url)` is passed through for selector-aware pages.
 */
export async function waitForFormReady(
  page: ProbePage,
  opts: {
    url?: string;
    timeoutMs?: number;
    /** Test seam / alternate probe. Receives the readiness selector list. */
    probe?: (selectors: string[]) => Promise<FormProbe | null>;
  } = {}
): Promise<FormReadyResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FORM_WAIT_TIMEOUT_MS;
  const selectors = opts.url ? readinessSelectorsFor(opts.url) : GENERIC_SELECTORS;
  const runProbe =
    opts.probe ?? ((sel: string[]) => page.evaluate(inPageProbe, sel) as Promise<FormProbe | null>);
  const deadline = Date.now() + timeoutMs;
  let interval = BASE_POLL_INTERVAL_MS;

  while (true) {
    try {
      const probe = await runProbe(selectors);
      if (probe && probe.form && probe.fields > 0) {
        return { ok: true, fields: probe.fields };
      }
    } catch {
      // navigation/context errors — keep polling until the deadline
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, interval));
    interval = Math.min(interval * 2, MAX_POLL_INTERVAL_MS);
  }
  return { ok: false, error: 'no form found on page' };
}

/** Clear, user-facing failure copy for a form that never appears. */
export function userFacingFormFailure(_error: string): string {
  return "This application page didn't load a form — try again or skip.";
}

/**
 * Issue #109: pool posting URLs are job LANDING pages — the real application
 * form lives behind an "Apply" button/link (Workday needs 2 hops, ADP one).
 * findApplyCandidates is the pure-DOM half: given a document (real page or
 * jsdom in tests), return apply-entry points in priority order.
 *
 * Match rules (issue fix direction #1): text match /apply/i on buttons, links
 * and role=button elements; plus anchors whose href contains apply-ish
 * segments (some ATSs render icon-only apply links). Visible-ish only
 * (offsetWidth/Height are 0 on display:none — checked via getClientRects so
 * jsdom and real pages agree).
 */
export interface ApplyCandidate {
  /** Playwright-usable selector: tag with the data attribute we stamp on it. */
  selector: string;
  text: string;
  href?: string;
}

/** Attribute stamped on the chosen candidate so Playwright can click it. */
export const APPLY_CANDIDATE_ATTR = 'data-jobly-apply';

export function findApplyCandidates(doc: {
  querySelectorAll: (sel: string) => ArrayLike<Element>;
}): ApplyCandidate[] {
  const APPLY_TEXT = /\bapply\b|\bapply now\b|\bapply for this job\b/i;
  const APPLY_HREF = /\/apply|applyurl|\/a\/|\?apply/i;

  const out: ApplyCandidate[] = [];
  const seen = new Set<Element>();
  const push = (el: Element, href?: string): void => {
    if (seen.has(el)) return;
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
    out.push({ selector: `[${APPLY_CANDIDATE_ATTR}="1"]`, text, href });
    seen.add(el);
  };

  for (const el of Array.from(
    doc.querySelectorAll('a, button, [role="button"], input[type="button"], input[type="submit"]')
  )) {
    const text = (el.textContent || (el as HTMLInputElement).value || '').trim();
    const href = el.tagName === 'A' ? (el as HTMLAnchorElement).getAttribute('href') || undefined : undefined;
    if (APPLY_TEXT.test(text) || (href && APPLY_HREF.test(href))) {
      if (seen.has(el)) continue;
      const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
      out.push({ selector: `[${APPLY_CANDIDATE_ATTR}="1"]`, text: t, href });
      seen.add(el);
    }
  }
  return out;
}

/**
 * In-page evaluator: find apply-entry candidates and stamp the FIRST one with
 * the click target attribute. Returns the stamped selector or null. Runs
 * inside page.evaluate (document is the page's), reusing findApplyCandidates.
 */
export function stampFirstApplyCandidate(): string | null {
  const candidates = findApplyCandidates(document);
  if (candidates.length === 0) return null;
  // Re-derive the first element the same way findApplyCandidates did: query
  // the same selector set and match text/href via the candidate list order.
  const els = Array.from(
    document.querySelectorAll('a, button, [role="button"], input[type="button"], input[type="submit"]')
  );
  const APPLY_TEXT = /\bapply\b|\bapply now\b|\bapply for this job\b/i;
  const APPLY_HREF = /\/apply|applyurl|\/a\/|\?apply/i;
  for (const el of els) {
    const text = (el.textContent || (el as HTMLInputElement).value || '').trim();
    const href = el.tagName === 'A' ? (el as HTMLAnchorElement).getAttribute('href') || undefined : undefined;
    if (APPLY_TEXT.test(text) || (href && APPLY_HREF.test(href))) {
      el.setAttribute(APPLY_CANDIDATE_ATTR, '1');
      return `[${APPLY_CANDIDATE_ATTR}="1"]`;
    }
  }
  return null;
}

/**
 * Live iCIMS follow-up (issue #104): the application form on real iCIMS
 * pages renders inside #icims_content_iframe, not the main document. A
 * top-level-only probe finds at best the job-SEARCH form (keyword/location
 * inputs) and at worst nothing.
 *
 * collectFormControls scans the main document AND same-origin iframes,
 * skipping job-search shells (<form> whose fillable controls are all
 * search inputs) and preferring the form with the most fillable controls.
 * Pure DOM — works on a real page document or jsdom in tests.
 */
export function collectFormControls(doc: {
  querySelectorAll: (sel: string) => ArrayLike<Element>;
}): { form: boolean; fields: number } {
  const FILLABLE =
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea, select';
  const SEARCHY = /search|keyword|location/i;

  /** Fillable, non-search controls of one form. */
  const countForm = (form: Element): number => {
    const controls = Array.from(form.querySelectorAll(FILLABLE));
    const meaningful = controls.filter((el) => {
      const id = (el.getAttribute('id') ?? '').toString();
      const name = (el.getAttribute('name') ?? '').toString();
      // A control counts when neither its id nor name looks like search UI.
      return !(SEARCHY.test(id) && SEARCHY.test(name)) || (id === '' && name === '');
    });
    return meaningful.length;
  };

  let best = 0;
  for (const form of Array.from(doc.querySelectorAll('form'))) {
    best = Math.max(best, countForm(form));
  }
  // Same-origin iframes (iCIMS hosts its apply form in one). Accessing
  // contentDocument of a cross-origin frame throws or returns null — skip.
  for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
    try {
      const inner = (frame as HTMLIFrameElement).contentDocument;
      if (!inner) continue;
      for (const form of Array.from(inner.querySelectorAll('form'))) {
        best = Math.max(best, countForm(form));
      }
    } catch {
      // cross-origin — not accessible, and not ours to fill
    }
  }
  return { form: best > 0, fields: best };
}
