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
/**
 * r18 (#434): Ashby renders its application form WITHOUT a <form> element —
 * a formless page counts as ready once it shows at least this many controls
 * (a real application form has several; newsletter/search widgets have 1-2,
 * and the #431 widget classifier rejects those pages outright anyway).
 */
export const FORMLESS_READY_FIELDS = 3;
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
  /**
   * Issue #431: the page is definitively NOT an application form (a
   * newsletter/subscribe/search/login widget). waitForFormReady fails fast
   * with the given reason instead of polling to the deadline.
   */
  reject?: { reason: string };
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

/**
 * r46 live finding (www.bamboohr.com homepage): a formless MARKETING page
 * whose only inputs are UI checkbox toggles counted as "form ready" — the
 * probe fell back to ALL page inputs when no <form> exists, 7 checkboxes
 * cleared the formless threshold, the fill stage "filled" the toggles, and
 * the run parked at a false "the form is filled" needs-you gate with zero
 * real fields. Readiness counts only APPLICATION fillables (text-like
 * inputs, textarea, select) — the same discipline collectFormControls
 * already applies to iCIMS shells. Exported for direct unit tests: the
 * function runs in-page via page.evaluate, where `document` is the page's.
 */
export function inPageProbe(_selectors: string[]): FormProbe {
  // The selector is INLINED on purpose: page.evaluate serializes ONLY the
  // function source, so any module-level reference (const, import) throws
  // ReferenceError in the page and readiness silently degrades to 0 forever.
  // This function must stay fully self-contained — no closures, no globals
  // beyond `document`.
  const form = document.querySelector('form');
  const controls = form
    ? form.querySelectorAll(
        'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea, select'
      )
    : document.querySelectorAll(
        'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea, select'
      );
  return { form: !!form, fields: controls.length };
}

/**
 * Poll the page until the application form is ready (form + at least one
 * recognizable control) or the deadline passes. Readiness is judged by the
 * probe (default: in-page DOM probe); the per-ATS selector list from
 * `readinessSelectorsFor(url)` is passed through for selector-aware pages.
 */
/** Issue #248 recheck delays after the first not-ready wait exhausts. */
export const RECHECK_DELAYS_MS = [5_000, 7_000]; // cumulative +5s / +12s

export async function waitForFormReady(
  page: ProbePage,
  opts: {
    url?: string;
    timeoutMs?: number;
    /** Test seam / alternate probe. Receives the readiness selector list. */
    probe?: (selectors: string[]) => Promise<FormProbe | null>;
    /**
     * Issue #248: hard outer deadline (epoch ms) the wait AND its rechecks
     * must fit inside — the apply agent passes its OPENING deadline so the
     * verdict can never land past it. Absent → the #104 fast poll runs
     * unchanged and there is NO recheck pass (existing callers keep the old
     * fast-fail behavior).
     */
    deadlineAtMs?: number;
    /** Issue #248: progress signal while waiting for a slow (Workday) form. */
    onWaiting?: () => void;
    /** Test seam: injectable clock (default Date.now). */
    now?: () => number;
    /** Test seam: injectable sleep (default setTimeout). */
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Promise<FormReadyResult> {
  const clock = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FORM_WAIT_TIMEOUT_MS;
  const selectors = opts.url ? readinessSelectorsFor(opts.url) : GENERIC_SELECTORS;
  const runProbe =
    opts.probe ?? ((sel: string[]) => page.evaluate(inPageProbe, sel) as Promise<FormProbe | null>);
  const outer = opts.deadlineAtMs;
  // The #104 fast poll's own deadline — only clamped by the outer OPENING
  // deadline when one was actually passed (never by a sentinel 0).
  const deadline =
    outer !== undefined ? Math.min(clock() + timeoutMs, outer) : clock() + timeoutMs;
  let interval = BASE_POLL_INTERVAL_MS;

  let rejected: string | null = null;
  const probeOnce = async (): Promise<number> => {
    try {
      const probe = await runProbe(selectors);
      if (probe && probe.reject) {
        // Issue #431: the probe has ruled the page out entirely — polling
        // longer cannot turn a newsletter form into an application form.
        rejected = probe.reject.reason;
        return 0;
      }
      return probe &&
        (probe.form || probe.fields >= FORMLESS_READY_FIELDS) &&
        probe.fields > 0
        ? probe.fields
        : 0;
    } catch {
      return 0; // navigation/context errors — keep polling until the deadline
    }
  };

  let fields = 0;
  while (true) {
    fields = await probeOnce();
    if (rejected !== null) return { ok: false, error: rejected };
    if (fields > 0) return { ok: true, fields };
    if (clock() >= deadline) break;
    await sleep(interval);
    interval = Math.min(interval * 2, MAX_POLL_INTERVAL_MS);
  }

  // Issue #248: the fast poll found nothing — Workday SPAs can take much
  // longer. When an outer deadline was passed (production: the OPENING
  // deadline), recheck at +5s and +12s INSIDE it before declaring failure,
  // emitting progress so the run modal shows waiting. No explicit deadline
  // (existing callers/tests) → the old fast-fail, unchanged.
  if (opts.deadlineAtMs === undefined) {
    return { ok: false, error: 'no form found on page' };
  }
  for (const delay of RECHECK_DELAYS_MS) {
    if (clock() >= outer!) break;
    const remaining = outer! - clock();
    opts.onWaiting?.();
    await sleep(Math.min(delay, remaining));
    if (clock() >= outer!) break;
    fields = await probeOnce();
    if (rejected !== null) return { ok: false, error: rejected };
    if (fields > 0) return { ok: true, fields };
  }
  return { ok: false, error: 'no form found on page' };
}

/** Clear, user-facing failure copy for a form that never appears. */
export function userFacingFormFailure(
  error: string,
  /** Issue #551: whether the hop loop ever SAW an Apply candidate. When it
   * never did (and no form rendered), the posting itself is the likely
   * problem — closed/removed — and the copy must say so instead of the
   * generic "didn't load a form" (r47's Ashby verdict hid the real story). */
  opts?: { sawApplyCandidate?: boolean }
): string {
  // Issue #431: the page HAD a form — just not an application form. The copy
  // must say what was found so the operator understands the skip.
  if (/non-application form/i.test(error ?? '')) {
    return 'This page has no application form — only a newsletter/search widget was found, and nothing was filled. Skip this job or open the listing to apply manually.';
  }
  if (opts?.sawApplyCandidate === false) {
    return 'No Apply control was found on the listing and no application form rendered — the posting may be closed or removed. Skip this job or open the listing to apply manually.';
  }
  return "This application page didn't load a form — try again or skip.";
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
