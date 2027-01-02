/**
 * PR-J §Failure taxonomy (docs/control-plane-safety-design.md): every terminal
 * failure carries exactly one enum value; free-form detail goes alongside it.
 * UNKNOWN_SUBMIT is reported as unknown — never as success, never retried
 * (PR-C owns that behavior; this module only names it).
 */

export const TAXONOMY = [
  'BLOCKED_ANTIBOT',
  'CAPTCHA_FAILED',
  'FORM_VALIDATION',
  'NEEDS_USER',
  'SESSION_AUTH',
  'JOB_CLOSED',
  'DUPLICATE',
  'RECIPE_BROKEN',
  'INFRA',
  'UNKNOWN_SUBMIT',
  // Issue #558 §2: the fit gate's auto-skip (server cross-encoder fit below
  // the configured threshold — the job was never attempted).
  'FIT_BELOW_THRESHOLD'
] as const;

export type FailureTaxonomy = (typeof TAXONOMY)[number];

/** Ordered rules — first match wins. Covers run-report's internal vocabulary. */
const RULES: { test: RegExp; taxonomy: FailureTaxonomy }[] = [
  { test: /fit_below_threshold|fit below threshold/i, taxonomy: 'FIT_BELOW_THRESHOLD' },
  { test: /antibot|anti-bot|blocked by|access denied|403|cloudflare/i, taxonomy: 'BLOCKED_ANTIBOT' },
  { test: /captcha/i, taxonomy: 'CAPTCHA_FAILED' },
  { test: /required field|validation|invalid |mandatory field|couldn't answer/i, taxonomy: 'FORM_VALIDATION' },
  { test: /apply (by|via) email|email-only|jobs@|need your help|manual/i, taxonomy: 'NEEDS_USER' },
  { test: /login-?wall|sign in|log in required|linkedin excluded|session expired|not attached/i, taxonomy: 'SESSION_AUTH' },
  { test: /timeout|timed out|net::|ERR_CONNECTION|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|window closed|target closed|page closed|browser (has been )?closed|infra|interrupted|took too long|couldn't reach/i, taxonomy: 'INFRA' },
  { test: /no longer|position (is )?closed|no longer accepting|filled|http\(s\) url|looks broken/i, taxonomy: 'JOB_CLOSED' },
  { test: /already applied|limit reached|per company|duplicate/i, taxonomy: 'DUPLICATE' },
  { test: /profile|resume|no file input|could not fill any fields|no form found|didn't load a form|did not load a form|recipe/i, taxonomy: 'RECIPE_BROKEN' }
];

/**
 * Map a failure string (raw internal or friendly copy) onto the enum.
 * Anything unrecognized — including empty input — is UNKNOWN_SUBMIT: honest
 * by default.
 */
export function classifyTaxonomy(error: string): FailureTaxonomy {
  if (!error) return 'UNKNOWN_SUBMIT';
  for (const rule of RULES) {
    if (rule.test.test(error)) return rule.taxonomy;
  }
  return 'UNKNOWN_SUBMIT';
}

/** PR-C stub bridge: run-report's FailureKind values onto the enum. */
export function taxonomyOfKind(kind: string): FailureTaxonomy {
  const MAP: Record<string, FailureTaxonomy> = {
    already_applied: 'DUPLICATE',
    limit_reached: 'DUPLICATE',
    job_email: 'NEEDS_USER',
    login_wall: 'SESSION_AUTH',
    captcha: 'CAPTCHA_FAILED',
    form_not_loaded: 'RECIPE_BROKEN',
    bad_link: 'JOB_CLOSED',
    timeout: 'INFRA',
    network: 'INFRA',
    crashed: 'INFRA',
    unknown: 'UNKNOWN_SUBMIT'
  };
  return MAP[kind] ?? 'UNKNOWN_SUBMIT';
}
