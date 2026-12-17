/**
 * Deterministic intent routing (v2 item 1, step 3): runs BEFORE the LLM call.
 * When the message clearly asks for job search / apply, the pipeline
 * (jobpond search → fit-score → jobs:results) fires directly and the LLM only
 * narrates; otherwise normal chat.
 */

export type JobIntent = 'search' | 'apply' | 'match' | null;

// Strong verb+object patterns — a match here is high confidence.
const SEARCH_PATTERNS: RegExp[] = [
  /\bfind\b[^.?!]*\b(jobs?|roles?|positions?|openings?|vacanc(y|ies)|gigs?|work)\b/i,
  /\b(search|look(ing)?|show|got|get|any|need|want|help)\b[^.?!]*\b(jobs?|roles?|positions?|openings?|vacanc(y|ies)|gigs?)\b/i,
  /\b(jobs?|roles?|positions?|openings?|vacanc(y|ies))\b[^.?!]*\b(for me|near me|available|to apply)\b/i,
  /\b(who'?s|what companies are|who is)\b[^.?!]*\bhiring\b/i,
  /\bhiring\b/i,
  /\bopenings?\b/i,
  /\bjobs?\s+match(ing)?\b/i
];

// "apply to jobs for me" / "apply for me" — the apply pipeline. Also matches
// the gerund ("start applying to…"), which previously fell through to null,
// and noun-before-verb compound phrasings ("find roles and apply to the best
// ones") where the job noun precedes "apply" — those previously routed as
// plain search and the turn announced work it never started.
const APPLY_PATTERNS: RegExp[] = [
  /\bapply(ing)?\b[^.?!]*\b(jobs?|positions?|roles?|for me)\b/i,
  /\b(jobs?|applications?|roles?|positions?|openings?)\b[^.?!]*\bapply(ing)?\b/i,
  /\b(jobs?|applications?)\b[^.?!]*\bapply(ing)?\b/i,
  // Cross-sentence compound commands ("Find the best roles. Apply to them.")
  // and "apply to/for the best…" with the noun in an earlier clause: an apply
  // verb anywhere in a message that also names job nouns anywhere.
  /\bapply(ing)?\b[\s\S]*\b(jobs?|positions?|roles?|openings?|match(es)?|ones?|top|best)\b/i,
  /\b(find|search|show|get)\b[^.?!]*\b(jobs?|positions?|roles?|openings?)\b[\s\S]*\bapply(ing)?\b/i,
  /\bfill\b[^.?!]*\bapplication/i
];

// Negated apply intent ("don't apply to these jobs", "stop applying") must
// NEVER reach the apply pipeline — with the autonomy fix that would START a
// run the user explicitly declined. Checked before APPLY_PATTERNS.
const APPLY_NEGATION_PATTERNS: RegExp[] = [
  /\b(do\s*not|don'?t|stop|no)\b[^.?!]*\bapply(ing)?\b/i,
  /\bapply(ing)?\b[^.?!]*\b(not|never|no more|stop)\b/i
];

// "jobs matching my resume" / "roles that match my resume" / "based on my
// resume" / "fit my CV" — search + score emphasis (bug 2: these were being
// caught by the broad SEARCH_PATTERNS first as plain job-search).
const MATCH_PATTERNS: RegExp[] = [
  /\b(jobs?|roles?|positions?|openings?)\b[^.?!]*\b(match(ing|es)?|fit(s|ting)?|suit(ed|able)?|based)\b[^.?!]*\b(my|the|on|for)?\s*(resume|cv|profile)\b/i,
  /\b(match(ed|ing)?|fit(s|ting)?|suit(ed|able)?|based)\b[^.?!]*\b(my|the)\b[^.?!]*\b(resume|cv|profile)\b/i,
  /\b(resume|cv|profile)\b\s*(—|-|to)?\s*based\s*(jobs?|roles?|positions?|search)?/i
];

/**
 * Pure intent detector. Returns the routed pipeline ('search' | 'apply' |
 * 'match') or null for normal chat. Order matters: apply/match are more
 * specific than search, and a NEGATED apply ("don't apply to these jobs")
 * must never route to the apply pipeline — it would start a run the user
 * explicitly declined.
 */
export function detectJobIntent(message: string): JobIntent {
  if (typeof message !== 'string' || message.trim() === '') return null;
  const negatedApply = APPLY_NEGATION_PATTERNS.some((p) => p.test(message));
  if (!negatedApply) {
    if (MATCH_PATTERNS.some((p) => p.test(message))) return 'match';
    if (APPLY_PATTERNS.some((p) => p.test(message))) return 'apply';
  }
  if (SEARCH_PATTERNS.some((p) => p.test(message))) return 'search';
  return null;
}
