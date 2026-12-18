/**
 * Issue #112 defect 5: raw internal error strings (Playwright timeouts, stack
 * traces, net:: codes) leaked into user-facing failure states. Apply failures
 * pass through here before being stored: known classes map to short friendly
 * copy, everything else gets a generic line. The raw error is logged (main
 * process console) for debugging, never shown to the user.
 */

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

const GENERIC = 'Something went wrong filling this application — retry, or skip it for now.';

/** Already user-facing copy that must pass through untouched. */
const PASSTHROUGH = [/^interrupted/, /^no resume/, /^agent page closed/, /^agent window navigated/];

export function friendlyFailure(raw: string): string {
  if (!raw || typeof raw !== 'string') return GENERIC;
  if (PASSTHROUGH.some((p) => p.test(raw))) return raw;
  for (const rule of RULES) {
    if (rule.test.test(raw)) return rule.friendly;
  }
  return GENERIC;
}
