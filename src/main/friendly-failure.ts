/**
 * Issue #112 defect 5: raw internal error strings (Playwright timeouts, stack
 * traces, net:: codes) leaked into user-facing failure states. Apply failures
 * pass through here before being stored: known classes map to short friendly
 * copy, everything else gets a generic line. The raw error is logged (main
 * process console) for debugging, never shown to the user.
 *
 * Error-handling audit (#528/quality program): the old catch-all was a hollow
 * "Something went wrong filling this application — retry, or skip it." That
 * violated the no-silent-generic rule. Now the fallback is TAXONOMY-aware (reuses
 * classifyTaxonomy, the enum every terminal failure already maps to) so an
 * unclassified-but-recognizable error names its class, and the true unknown gets
 * a line that names the situation + the safe state + an actionable path — never
 * a bare retry.
 */

import { classifyTaxonomy, type FailureTaxonomy } from './failure-taxonomy';

type Rule = { test: RegExp; friendly: string };

const RULES: Rule[] = [
  {
    test: /timeout|timed out/i,
    friendly: 'This application page took too long to load — try again or skip it.'
  },
  {
    test: /target closed|page closed|browser (has been )?closed|window closed/i,
    friendly: 'The application window closed unexpectedly — retry to continue.'
  },
  {
    test: /net::|ERR_CONNECTION|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i,
    friendly: "Couldn't reach this application page — check your connection and retry."
  },
  {
    test: /http\(s\) URL/i,
    friendly: 'This job link looks broken — skip it and try the next one.'
  },
  {
    test: /no form found|did not load a form|didn't load a form/i,
    friendly: "This application page didn't load a form — try again or skip."
  },
  // Issue #153: a named Chrome profile held by another browser window is a
  // user-actionable state — surface it verbatim (no silent profile swap).
  {
    test: /profile ".*" is in use/i,
    friendly: 'That Chrome profile is in use — close the other window or pick another profile.'
  }
];

/** Situation-naming fallback for a genuinely-unclassified failure. */
function unknownFallback(): string {
  return "This application didn't complete and I couldn't determine a cause — the page may have changed mid-fill. Your queue is untouched; retry, or apply manually in your browser.";
}

/** Already user-facing copy that must pass through untouched. */
const PASSTHROUGH = [/^interrupted/, /^no resume/, /^agent page closed/, /^agent window navigated/];

/** Class-aware copy for a raw error that maps to a taxonomy class but no rule. */
function taxonomyFallback(raw: string): string {
  switch (classifyTaxonomy(raw)) {
    case 'BLOCKED_ANTIBOT':
      return "The site blocked this application (anti-bot), so I stopped rather than fight it — apply in your browser manually.";
    case 'CAPTCHA_FAILED':
      return "This application hit a captcha I couldn't pass — I stopped without submitting anything. Apply in your browser manually.";
    case 'SESSION_AUTH':
      return 'This site needs you to sign in before it accepts an application — complete the sign-in, then apply in your browser.';
    case 'FORM_VALIDATION':
      return 'A required field on this form could not be answered confidently, so I left it for you rather than guess.';
    case 'JOB_CLOSED':
      return 'This job posting looks closed or already filled — nothing was submitted. Skip it.';
    case 'DUPLICATE':
      return "This looks like an application you've already sent or a per-company limit — I skipped it.";
    case 'RECIPE_BROKEN':
      return "I couldn't reliably map this page's fields to your profile — apply in your browser manually so nothing is mis-filled.";
    default:
      return unknownFallback(); // INFRA / NEEDS_USER / UNKNOWN_SUBMIT → honest situation line
  }
}

export function friendlyFailure(raw: string): string {
  if (!raw || typeof raw !== 'string') return unknownFallback();
  if (PASSTHROUGH.some((p) => p.test(raw))) return raw;
  for (const rule of RULES) {
    if (rule.test.test(raw)) return rule.friendly;
  }
  return taxonomyFallback(raw);
}
