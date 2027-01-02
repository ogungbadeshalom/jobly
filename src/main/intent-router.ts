/**
 * Deterministic intent routing (v2 item 1, step 3): runs BEFORE the LLM call.
 * When the message clearly asks for job search / apply, the pipeline
 * (jobpond search → fit-score → jobs:results) fires directly and the LLM only
 * narrates; otherwise normal chat.
 */

export type QueueIntent =
  | 'queue-stop'
  | 'queue-clear'
  | 'queue-remove-failed'
  | 'queue-include'
  | 'queue-confirm';

export type JobIntent = 'search' | 'apply' | 'match' | 'fresh' | QueueIntent | null;

// ── PR-K: STEP 0 intent classification (docs/control-plane-safety-design.md
// §PR-K). Classifies BEFORE any tool call on every user message: MANAGE
// (change/inspect state), ACT (search/queue/apply jobs), ASK (question). ──

export type ControlIntent = 'MANAGE' | 'ACT' | 'ASK';

export interface IntentClassification {
  intent: ControlIntent;
  /** MANAGE verbs found in the message (drives control-tool selection). */
  manageVerbs: string[];
  /** ACT verbs found in the message (drives mixed-instruction splitting). */
  actVerbs: string[];
  /** True when the message mixes a MANAGE instruction with an ACT instruction —
   * the MANAGE part runs first, the ACT part waits for confirmation. */
  mixed: boolean;
  /** True when a MANAGE verb has no target (scope ambiguous → ASK ONE question). */
  scopeAmbiguous: boolean;
}

const MANAGE_VERBS = [
  'wipe', 'clear', 'empty', 'purge', 'delete', 'remove', 'stop', 'pause',
  'halt', 'cancel', 'resume', 'restart', 'reset', 'show', 'list', 'count'
];

// Issue #352: a bare manage verb ("resume", "list") must mean queue control,
// not ordinary chat that merely CONTAINS the word. Two gate conditions, either
// of which qualifies a message:
//  (1) IMPERATIVE POSITION — the verb opens the message (after optional polite
//      lead-ins "can you / could you / please / jobly"). "resume", "stop",
//      "list the queued jobs", "show the queue" all qualify. "give me a long
//      list of tips" does not — the verb is not in imperative position.
//  (2) QUEUE/RUN CONTEXT — a control-plane scope noun (queue/run/panel/…) in
//      the same clause as the verb. "pause the run", "can you wipe the queues
//      in the applications panel?" qualify.
// Plus a hard exclusion: CV-context "resume" (near my/improve/review/…) NEVER
// counts, even in imperative position — "improve my resume" must reach the LLM.
const MANAGE_LEADIN = String.raw`(?:can\s+you\s+|could\s+you\s+|please\s+|jobly,?\s+)*`;
const MANAGE_SCOPE_NOUNS =
  String.raw`\b(queues?|jobs?|roles?|positions?|openings?|applications?|panel|panels?|run|runs?|batch|loop|settings?|history|everything|all)\b`;
// CV/resume document context: if "resume"/"restart"/"clear" etc. sit next to
// CV words, the verb targets the document, not the run.
const CV_CONTEXT =
  String.raw`\b(resume|cv|profile|cover\s+letter|summary)\b[^.?!]{0,30}?\b(improv(e|ing)|review|update|rewrit(e|ing)|edit|fix|polish|tailor|needs?\b)|\b(improv(e|ing)|review|update|rewrit(e|ing)|edit|fix|polish|tailor)\b[^.?!]{0,30}?\b(resume|cv|profile|cover\s+letter|summary)\b|\b(my|the)\s+(resume|cv)\b|\bresume\s+(summary|tips|advice|review|help)\b`;

function isImperativeManage(verb: string, text: string): boolean {
  return new RegExp(String.raw`^\s*` + MANAGE_LEADIN + verb + String.raw`(d|s|ed|ing)?\b`, 'i').test(text);
}

// Issue #364: bare "job(s)" inside ordinary job-seeker language ("a job
// search", "my job hunt", "the job applications/postings") is NOT a queue
// scope noun. Scrub those phrases (length-preserving) before the same-clause
// window test so they can never qualify a manage verb.
const ORDINARY_JOB_PHRASES =
  String.raw`\b(?:a|the|my|your|our|this|that|during)\s+jobs?\s+(?:search(?:es)?|hunt(?:s)?|applications?|postings|fairs?|markets?|offers?|listings?|alerts?)\b|\bjobs?\s+(?:search|hunt)\b`;

function hasManageScopeNearVerb(verb: string, text: string): boolean {
  // Same clause = the scope noun appears before the next clause separator
  // after the verb (or the verb appears after a scope noun in the clause).
  const clauseRe = new RegExp(
    String.raw`\b${verb}(d|s|ed|ing)?\b[^.?!]{0,40}?` + MANAGE_SCOPE_NOUNS +
      String.raw`|` + MANAGE_SCOPE_NOUNS + String.raw`[^.?!]{0,40}?\b${verb}(d|s|ed|ing)?\b`,
    'i'
  );
  const scrubbed = text.replace(new RegExp(ORDINARY_JOB_PHRASES, 'gi'), (m) => ' '.repeat(m.length));
  return clauseRe.test(scrubbed);
}

const ACT_VERBS = ['find', 'search', 'apply', 'queue', 'choose', 'get'];

/** Destructive manage verbs (issue #380 export: confirmation copy gating). */
export const DESTRUCTIVE_MANAGE_VERBS = ['wipe', 'clear', 'empty', 'purge', 'delete', 'remove', 'reset'];

// Issue #380: noun-phrase "queue" is not an ACT verb. (a) "the queued jobs" /
// "queued roles" — a past participle directly modifying a job noun is an
// ADJECTIVE; (b) "my queue" / "the queue" — the noun itself after a
// determiner. Without this guard, "list the queued jobs" and "list my queue"
// classify as mixed MANAGE+ACT turns and the chat layer appends
// wipe-confirmation copy to a read-only listing.
const QUEUE_NOUN_PHRASE =
  String.raw`\bqueued\s+(?=(?:jobs?|roles?|positions?|openings?|applications?|ones?|listings?|rows?)\b)` +
  String.raw`|\b(?:the|my|your|our|this|that)\s+queues?\b`;

// A MANAGE verb with no queue/panel/run/settings target in the same message is
// scope-ambiguous ("wipe" — wipe WHAT?). The noun list mirrors the
// queue-management context nouns plus settings/data/chats.
const SCOPE_NOUNS =
  String.raw`\b(queues?|jobs?|roles?|positions?|openings?|applications?|panel|panels?|run|runs?|settings?|data|chats?|history|list|lists?|everything|all)\b`;

/** First intent verb (MANAGE or ACT) by position in the message, or null. */
function firstIntentVerb(text: string, manageVerbs: string[], actVerbs: string[]): string | null {
  let first: { verb: string; idx: number } | null = null;
  for (const v of [...manageVerbs, ...actVerbs]) {
    const m = text.match(new RegExp(String.raw`\b${v}(d|s|ed|ing)?\b`, 'i'));
    if (m && m.index !== undefined && (first === null || m.index < first.idx)) {
      first = { verb: v, idx: m.index };
    }
  }
  return first?.verb ?? null;
}

/**
 * PR-K STEP 0. Pure classifier — no side effects. Order: MANAGE beats ACT
 * (a management verb aimed at queue state must never route to job tools),
 * and MANAGE beats ASK (a question ABOUT wiping is still a wipe request).
 */
export function classifyIntent(message: string): IntentClassification {
  const text = typeof message === 'string' ? message : '';
  // Issue #352 gate: a manage verb only counts when it carries queue/run
  // context (imperative position or a scope noun in the same clause) AND is
  // not a CV-context "resume"/"clear" mention.
  const manageVerbs = MANAGE_VERBS.filter((v) => {
    if (!new RegExp(String.raw`\b${v}(d|s|ed|ing)?\b`, 'i').test(text)) return false;
    if (isImperativeManage(v, text) || hasManageScopeNearVerb(v, text)) {
      return !new RegExp(CV_CONTEXT, 'i').test(text);
    }
    return false;
  });
  let actVerbs = ACT_VERBS.filter((v) => new RegExp(String.raw`\b${v}(d|s|ed|ing)?\b`, 'i').test(text));
  // Issue #380: noun-phrase "queue"/"queued" ("the queued jobs", "my queue")
  // is not an ACT verb — drop it so read-only manage turns stay unmixed.
  if (new RegExp(QUEUE_NOUN_PHRASE, 'i').test(text)) {
    actVerbs = actVerbs.filter((v) => v !== 'queue');
  }
  // Issue #375: an informational advice ask ("give me a list of tips for
  // staying organized during a job search") contains incidental ACT-verb
  // WORDS — "search" inside the noun phrase "a job search" — that must never
  // classify the turn ACT. Advice shapes reach the LLM (ASK) unless a real
  // MANAGE verb already claimed the turn (computed above).
  if (hasAdviceShape(text)) actVerbs = [];
  // Halt-verb governance: "stop applying", "cancel the apply", "pause the
  // search" — the ACT verb is the OBJECT of the manage verb (same clause,
  // adjacent), so the turn is pure MANAGE, not a mixed instruction. A clause
  // separator ("wipe the queue, then apply to 5 jobs") keeps it mixed.
  const governed = new RegExp(
    String.raw`\b(stop|halt|cancel|pause|resume|restart)(d|s|ed|ing)?\b[^.?!]{0,15}?\b(apply|fill|search|queue|find|choose|get)(d|s|ed|ing)?\b`,
    'i'
  ).test(text);
  const freeActVerbs = governed ? [] : actVerbs;
  // Only destructive verbs have ambiguous scope ("wipe" — wipe WHAT?).
  // Stop/pause/show/count have well-defined control tools regardless.
  const destructive = manageVerbs.some((v) => DESTRUCTIVE_MANAGE_VERBS.includes(v));
  const hasScope = new RegExp(SCOPE_NOUNS, 'i').test(text);

  if (manageVerbs.length > 0) {
    // The first verb in the message decides the turn: an ACT verb leading
    // ("Apply to the 3 best-fit jobs… list it for me before review") means
    // the manage word appears only inside the follow-up instruction — the
    // turn is ACT, not MANAGE. MANAGE still beats ACT when the manage verb
    // leads ("wipe the queue then apply to 5 jobs" — mixed, MANAGE first).
    const firstVerb = firstIntentVerb(text, MANAGE_VERBS, ACT_VERBS);
    if (firstVerb !== null && ACT_VERBS.includes(firstVerb)) {
      return { intent: 'ACT', manageVerbs: [], actVerbs: freeActVerbs, mixed: false, scopeAmbiguous: false };
    }
    return {
      intent: 'MANAGE',
      manageVerbs,
      actVerbs: freeActVerbs,
      mixed: freeActVerbs.length > 0,
      scopeAmbiguous: destructive && !hasScope
    };
  }
  if (actVerbs.length > 0)
    return { intent: 'ACT', manageVerbs: [], actVerbs, mixed: false, scopeAmbiguous: false };
  return { intent: 'ASK', manageVerbs: [], actVerbs: [], mixed: false, scopeAmbiguous: false };
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12
};

const JOB_NOUN = String.raw`\b(?:best|top|jobs?|roles?|positions?|openings?|matches?|ones?|listings?)\b`;

/**
 * Explicit count in an apply request: "apply to the 3 best-fit jobs",
 * "apply to my top 5 roles", "apply to the three best ones". Only a number
 * adjacent to a job/best/top noun counts — "apply to jobs posted in the
 * last 3 days" must not limit the plan. Returns null when no explicit
 * count is present (= plan the whole queue).
 */
export function parseJobCount(message: string): number | null {
  if (typeof message !== 'string') return null;
  // Issue #560 angle 2: ordinal references — "apply to the first three" /
  // "apply to the first 3" count the visible queue's head. Time-window
  // phrases ("posted in the first 3 days") never count.
  const ordinal = message.match(
    /\bfirst\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?!\s*(?:day|week|month|year|hour))/i
  );
  if (ordinal) {
    const n = Number(ordinal[1]) || NUMBER_WORDS[ordinal[1].toLowerCase()];
    return n >= 1 ? n : null;
  }
  const numeral =
    message.match(new RegExp(String.raw`\b(\d{1,3})\b[^.?!]{0,30}?` + JOB_NOUN, 'i')) ??
    message.match(/\btop\s+(\d{1,3})\b/i);
  if (numeral) {
    const n = Number(numeral[1]);
    return n >= 1 ? n : null;
  }
  const word = message.match(
    new RegExp(String.raw`\b(` + Object.keys(NUMBER_WORDS).join('|') + String.raw`)\b[^.?!]{0,30}?` + JOB_NOUN, 'i')
  );
  return word ? NUMBER_WORDS[word[1].toLowerCase()] : null;
}

// ── Issue #340 defect 2: company-scope extraction for apply commands. ──
// "apply to the 2 mock jobs only: Acme Corp and Pixel Works" used to plan the
// WHOLE queue — the scope phrasing was never parsed. Extract the named
// companies ("only: X and Y" / "X and Y only") and exclusions ("do not
// include X or Y", "don't apply to X") before planning.

export interface JobScope {
  /** Companies the run MUST be limited to ("only"). Empty = no include-filter. */
  companies: string[];
  /** Companies the run must NOT touch ("do not include" / "don't apply to"). */
  excluded: string[];
  /**
   * Issue #397: role/title exclusion terms ("except the barista role") —
   * matched case-insensitively as substrings against job TITLES in the plan
   * set (role names are not proper nouns, so the company span never sees
   * them).
   */
  excludedTitles: string[];
}

// Multi-word company names: capitalized words, optionally joined by
// connectors ("and", "&", "+", commas, "or"). Splits an "only:" / exclusion
// list into company names.
function splitCompanyList(list: string): string[] {
  return list
    .split(/\s*(?:,|&|\+|\bor\b|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 1 && !/^(i|we|you|me|us|it|apply|the|to)$/i.test(s));
}

// Capitalized span (company names may be multi-word, joined by connectors).
const COMPANY_SPAN = String.raw`((?:[A-Z][\w&'.]*\s*(?:(?:and|&|\+|or)\s+)?)+)`;

export function parseJobScope(message: string): JobScope | null {
  if (typeof message !== 'string') return null;
  const companies: string[] = [];
  const excluded: string[] = [];
  const excludedTitles: string[] = [];
  // Include-list: "only: X and Y" / "just X and Y" / "X and Y only".
  // Case-SENSITIVE spans (proper nouns) — an insensitive span would swallow
  // leading verb phrases ("apply to …") into the company list.
  const lead = message.match(new RegExp(String.raw`\b(?:only|just)\b\s*:?\s*` + COMPANY_SPAN, 'g'));
  for (const m of lead ?? []) {
    for (const c of splitCompanyList(m.replace(/^\s*(?:only|just)\b\s*:?\s*/, ''))) companies.push(c);
  }
  // Trailing "… only" (before punctuation): "apply to Acme Corp and Pixel Works only".
  const trail = message.match(new RegExp(COMPANY_SPAN + String.raw`\s*,?\s+only\b`));
  if (trail) {
    for (const c of splitCompanyList(trail[1])) companies.push(c);
  }
  // Exclusions: "do not include X or Y", "don't apply to X", "exclude X".
  const excl = message.match(
    new RegExp(String.raw`\b(?:do\s*not|don'?t)\s+(?:include|apply\s+to|touch)\b\s*:?\s*` + COMPANY_SPAN, 'i')
  );
  if (excl) {
    for (const c of splitCompanyList(excl[1])) excluded.push(c);
  }
  const excl2 = message.match(new RegExp(String.raw`\b(?:exclude|skip|omit)\b\s*:?\s*` + COMPANY_SPAN, 'i'));
  if (excl2) {
    for (const c of splitCompanyList(excl2[1])) excluded.push(c);
  }
  // Issue #381: softer exclusion phrasings — "excluding X", "except X",
  // "without X", "but not X", "no X". The company span stays CASE-SENSITIVE
  // (proper nouns only) so weak triggers like "no"/"without" cannot swallow
  // ordinary lowercase phrasing.
  const excl3 = message.match(
    new RegExp(String.raw`\b(?:[Ee]xcluding|[Ee]xcept|[Ww]ithout|[Bb]ut\s+not|[Nn]o)\b\s*:?\s*` + COMPANY_SPAN)
  );
  if (excl3) {
    for (const c of splitCompanyList(excl3[1])) excluded.push(c);
  }
  // Issue #397: role/title exclusion shapes — "except the X role", "except X
  // roles", "everything except X", "all jobs except X", "but not the X role".
  // The role term is ordinary lowercase text, so the CASE-SENSITIVE company
  // span above never captures it: the exclusion was silently dropped and the
  // plan included the role the user explicitly excluded. Capture the term and
  // match it against job titles (case-insensitive substring).
  const ROLE_NOUN = String.raw`(?:roles?|positions?|openings?|jobs?)`;
  const stripRoleNoun = (t: string): string =>
    t.replace(new RegExp(String.raw`\s+` + ROLE_NOUN + String.raw`\s*$`, 'i'), '').trim();
  // (a) trailing role noun marks the term as a role: "except the barista
  //     role", "excluding senior barista roles".
  const roleExcl = message.match(
    new RegExp(
      String.raw`\b(?:except|excluding|but\s+not)\s+(?:the\s+)?(.+?)\s+` +
        ROLE_NOUN +
        String.raw`\s*(?=[.,;!?]|$)`,
      'i'
    )
  );
  if (roleExcl) {
    for (const t of splitCompanyList(roleExcl[1])) excludedTitles.push(t);
  }
  // (b) framing + "except" with no role noun: "everything except barista",
  //     "all jobs except the night shift". Proper-noun captures are skipped —
  //     those are company names, already handled by the company span above.
  const framedExcl = message.match(
    new RegExp(
      String.raw`\b(?:(?:all|any)\s+` + ROLE_NOUN + String.raw`|everything)\s+except\s+(?:the\s+)?(.+?)\s*(?=[.,;!?]|$)`,
      'i'
    )
  );
  if (framedExcl) {
    const term = stripRoleNoun(framedExcl[1]);
    const words = term.split(/\s+/).filter(Boolean);
    const allCapitalized = words.length > 0 && words.every((w) => /^[A-Z]/.test(w));
    if (term.length > 1 && !allCapitalized) excludedTitles.push(term);
  }
  if (companies.length === 0 && excluded.length === 0 && excludedTitles.length === 0) return null;
  const uniq = (xs: string[]): string[] => [...new Set(xs.map((x) => x.toLowerCase()))];
  return { companies: uniq(companies), excluded: uniq(excluded), excludedTitles: uniq(excludedTitles) };
}

// ── Issue #397: fail-closed exclusion handling (#369 guarantee). An
// exclusion clause that is DETECTED (any exclusion marker present) but cannot
// be resolved to a concrete row in the plan set must NEVER silently plan the
// whole set — the caller must ask the user to clarify instead. Two layers:
//  (a) marker present but nothing parsed (neither company nor role terms);
//  (b) exclusions parsed but none of them match any queued row (company set
//      membership, or title substring) — the plan would equal the unfiltered
//      set, silently including whatever the user meant to leave out.
// An inclusion-only scope ("only: Acme Corp") is a concrete instruction and
// never triggers clarification. ──

const EXCLUSION_MARKER_RE = new RegExp(
  String.raw`\b(?:do\s*not|don'?t)\s+(?:include|apply\s+to|touch)\b` +
    String.raw`|\b(?:exclude[sd]?|excluding|except|without|skip(?:ping)?|omitt?(?:ing|ed)?)\b` +
    String.raw`|\bbut\s+not\b`,
  'i'
);

/** True when the message carries any exclusion marker ("except", "excluding", …). */
export function hasExclusionMarker(message: string): boolean {
  if (typeof message !== 'string') return false;
  return EXCLUSION_MARKER_RE.test(message);
}

export function exclusionClarificationNeeded(
  message: string,
  rows: Array<{ title?: unknown; company?: unknown }>
): boolean {
  if (typeof message !== 'string' || !hasExclusionMarker(message)) return false;
  const scope = parseJobScope(message);
  const hasExclusions =
    (scope?.excluded.length ?? 0) > 0 || (scope?.excludedTitles.length ?? 0) > 0;
  if (!hasExclusions) {
    // Inclusion-only scope ("only: Acme Corp") is concrete — no ambiguity.
    if ((scope?.companies.length ?? 0) > 0) return false;
    return true;
  }
  const companyBan = new Set(scope!.excluded);
  const titleBans = scope!.excludedTitles;
  for (const r of rows ?? []) {
    const co = String(r?.company ?? '').toLowerCase();
    const ti = String(r?.title ?? '').toLowerCase();
    if (co && companyBan.has(co)) return false;
    for (const t of titleBans) {
      if (ti && (ti.includes(t) || t.includes(ti))) return false;
    }
  }
  return true;
}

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

// Issue #375: informational/advice shapes. Long-form advice prompts ("give me
// a list of tips for staying organized during a job search", "write a guide
// about interviewing", "how do I prepare for interviews") contain incidental
// job-search PHRASING but no imperative action verb toward finding jobs —
// they must classify CHAT/ASK and reach the LLM, never the search pipeline
// (which auto-enqueues). Checked before SEARCH classification; a real action
// request toward jobs ("find me jobs") never matches these shapes.
export const ADVICE_SHAPE_PATTERN = new RegExp(
  String.raw`\bhow\s+(?:do|did|can|could|should|would)\s+(?:i|we|you|one)\b` +
    String.raw`|\bhow\s+to\b` +
    String.raw`|\b(?:tips?|tip|advice|guidance|pointers?|best\s+practices?|suggestions?)\b` +
    String.raw`|\b(?:write|writing|draft|create|creating|put\s+together|give\s+me|share|send)\b[^.?!]{0,40}?\b(?:guide|guides|checklist|checklists|template|templates|list\s+of\s+(?:tips|things|steps|ways)|article|post|breakdown|overview)\b` +
    String.raw`|\b(?:what|which)\s+(?:are|is|do|does|can|should)\b[^.?!]{0,40}?\b(?:i|we|you)\b`,
  'i'
);

/** True when the message is an informational advice ask, not a job action. */
export function hasAdviceShape(message: string): boolean {
  if (typeof message !== 'string') return false;
  return ADVICE_SHAPE_PATTERN.test(message);
}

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
  // Issue #410: quantifier references ("apply to all of them", "apply to
  // those") — the displayed-results set is the antecedent, same as "the best
  // ones" (#379). Without them/these/thoses here the turn routed null and the
  // user was sent in a circle.
  /\bapply(ing)?\b[\s\S]*\b(jobs?|positions?|roles?|openings?|match(es)?|ones?|top|best|them|these|those)\b/i,
  /\b(find|search|show|get)\b[^.?!]*\b(jobs?|positions?|roles?|openings?)\b[\s\S]*\bapply(ing)?\b/i,
  /\bfill\b[^.?!]*\bapplication/i
];

// Negated apply intent ("don't apply to these jobs", "stop applying") must
// NEVER reach the apply pipeline — with the autonomy fix that would START a
// run the user explicitly declined. Checked before APPLY_PATTERNS.
// Issue #265: "fill" is an apply verb too (APPLY_PATTERNS ends with
// fill…application) — the negation guard must cover stop-phrasings built on
// it ("don't fill any more applications"), which previously routed APPLY and
// started a run.
const APPLY_NEGATION_PATTERNS: RegExp[] = [
  /\b(do\s*not|don'?t|stop|no)\b[^.?!]*\b(apply(ing)?|fill(ing)?)\b/i,
  /\b(apply(ing)?|fill(ing)?)\b[^.?!]*\b(not|never|no more|stop)\b/i,
  // Issue #410: the queue-verb bridge shares the negation guard — "don't
  // queue them" is a refusal, never a plan.
  /\b(do\s*not|don'?t|stop|no)\b[^.?!]*\bqueue(ing)?\b/i,
  /\bqueue(ing)?\b[^.?!]*\b(not|never|no more|stop)\b/i
];

/**
 * Issue #265: queue-management intents. The dispatch table had no management
 * verbs, so destructive/stop instructions misread as work requests — the
 * search pipeline auto-enqueues every fetched job (literally "queues MORE
 * jobs") and stop-phrasings could even start runs. These patterns are checked
 * BEFORE search/apply/match: a management verb aimed at the queue must act on
 * queue state, never fetch new jobs or start work.
 *
 * Every pattern pairs a management verb with queue/panel context (job nouns,
 * "queue", "run", "applications") so ordinary chat mentioning the words
 * separately ("I need to wipe my hard drive to fix jobs performance") stays
 * null. KEPT DELIBERATELY CONSERVATIVE — a false management match silently
 * blocks a legitimate search, so each verb demands its queue context in the
 * SAME clause-span.
 */

// "wipe the queues", "clear my queue", "wipe/clear the jobs in the
// applications panel" — destructive. Paired verb+context within one span.
const QUEUE_CLEAR_PATTERNS: RegExp[] = [
  String.raw`\b(wipe|clear|empty|purge|flush|reset)\b[^.?!]{0,40}?\b(queues?|jobs?|roles?|positions?|openings?|applications?|panel)\b`,
  String.raw`\b(queues?|jobs?|roles?|positions?|openings?|applications?)\b[^.?!]{0,40}?\b(wipe|wiped|cleared|empty|emptied|purged|flushed|reset)\b`,
  String.raw`\bget\s+rid\s+of\b[^.?!]{0,60}?\b(all\s+)?(the\s+)?(queues?|jobs?|roles?|positions?|openings?|applications?)\b`,
  String.raw`\b(remove|delete)\b[^.?!]{0,40}?\b(all|any)\b[^.?!]{0,40}?\b(queues?|jobs?|roles?|positions?|openings?|applications?)\b`
].map((s) => new RegExp(s, 'i'));

// "stop the run", "pause the run", "stop everything", "cancel the whole run"
// — halts the active apply run. Note "stop applying" is intentionally ABSENT:
// the apply negation guard already nulls it and it must not become a stop
// action with run semantics (a plain refusal is the correct old behavior).
const QUEUE_STOP_PATTERNS: RegExp[] = [
  String.raw`\b(stop|halt|abort|kill|end|cancel|pause|hold)\b[^.?!]{0,40}?\b(the\s+)?(whole\s+|entire\s+|current\s+)?(run|runs?|everything|all|batch|loop)\b`,
  String.raw`\b(put|hold)\b[^.?!]{0,20}?\b(everything|the\s+run|it\s+all)\b[^.?!]{0,20}?\b(on\s+(hold|pause)|on\s+ice)\b`
].map((s) => new RegExp(s, 'i'));

// "remove the failed jobs/rows", "clean up failed applications" — dead-row
// cleanup (the panel's Remove action, issue #188).
const QUEUE_REMOVE_FAILED_PATTERNS: RegExp[] = [
  String.raw`\b(remove|delete|clean\s*up|clear|drop)\b[^.?!]{0,40}?\b(the\s+|all\s+)?(failed|dead|errored?|stuck)\b[^.?!]{0,40}?\b(rows?|jobs?|roles?|positions?|applications?|ones?)\b`,
  String.raw`\b(failed|dead|errored?|stuck)\b[^.?!]{0,40}?\b(rows?|jobs?|roles?|applications?|ones?)\b[^.?!]{0,40}?\b(remove|delete|go|gone)\b`
].map((s) => new RegExp(s, 'i'));

// "re-include the excluded jobs", "put the excluded jobs back" — returns
// excluded rows to the working queue (the panel's Include action).
const QUEUE_INCLUDE_PATTERNS: RegExp[] = [
  String.raw`\b(re-?include|un-?exclude|include)\b[^.?!]{0,40}?\b(excluded|skipped|removed)\b[^.?!]{0,40}?\b(jobs?|roles?|positions?|applications?|ones?|rows?)\b`,
  String.raw`\b(excluded|skipped)\b[^.?!]{0,40}?\b(jobs?|roles?|positions?|applications?|ones?|rows?)\b[^.?!]{0,40}?\b(back|again|re-?include|include)\b`,
  String.raw`\bput\b[^.?!]{0,40}?\b(excluded|skipped)\b[^.?!]{0,40}?\b(jobs?|roles?|positions?|applications?|ones?|rows?)\b[^.?!]{0,40}?\bback\b`
].map((s) => new RegExp(s, 'i'));

// Explicit confirmation of a pending destructive action ("yes, wipe them",
// "confirm", "do it"). Matched ONLY while a wipe is armed (index.ts checks
// this before treating the message as queue-confirm). Anchored to the START
// of the message: "are you sure the queue is big?" must NOT execute a wipe —
// only a message that OPENS with the confirmation does.
const QUEUE_CONFIRM_PATTERNS: RegExp[] = [
  String.raw`^\s*(yes|yeah|yep|yup|confirm|confirmed|sure|do\s+it|go\s+ahead|proceed)\b`
].map((s) => new RegExp(s, 'i'));

// "jobs matching my resume" / "roles that match my resume" / "based on my
// resume" / "fit my CV" — search + score emphasis (bug 2: these were being
// caught by the broad SEARCH_PATTERNS first as plain job-search).
const MATCH_PATTERNS: RegExp[] = [
  /\b(jobs?|roles?|positions?|openings?)\b[^.?!]*\b(match(ing|es)?|fit(s|ting)?|suit(ed|able)?|based)\b[^.?!]*\b(my|the|on|for)?\s*(resume|cv|profile)\b/i,
  /\b(match(ed|ing)?|fit(s|ting)?|suit(ed|able)?|based)\b[^.?!]*\b(my|the)\b[^.?!]*\b(resume|cv|profile)\b/i,
  /\b(resume|cv|profile)\b\s*(—|-|to)?\s*based\s*(jobs?|roles?|positions?|search)?/i
];

// Issue #273: "find me new matches" / "any new jobs?" / "check for new
// roles" — the fresh-match sweep. Checked BEFORE the broad SEARCH_PATTERNS
// (which would otherwise swallow "find new jobs" as a plain keyword search
// and auto-enqueue the results through the panel). A fresh ask wants the
// sweep pipeline: fetch recent + diff against the seen-store + present only.
const FRESH_PATTERNS: RegExp[] = [
  /\bnew\s+(matches?|jobs?|roles?|positions?|openings?|listings?)\b/i,
  /\bfresh\s+(jobs?|roles?|matches?|openings?|listings?)\b/i,
  /\b(check|look|see)\b[^.?!]*\bfor\b[^.?!]*\bnew\b[^.?!]*\b(jobs?|roles?|matches?|openings?)\b/i,
  /\bwhat'?s\s+new\b/i,
  /\banything\s+new\b/i
];

// Issue #410: quantifier-reference QUEUE phrasings — "queue all of them",
// "queue them", "queue all the frontend jobs", "queue the ones you like".
// These reference the DISPLAYED results (or the queue) and mean "add them to
// the apply plan", exactly like "apply to the best ones" (#379). They used to
// route null (no queue-add intent existed) while the LLM kept suggesting
// them. Checked AFTER the queue-management patterns: a management verb aimed
// at queue state ("wipe the queue", "remove the failed ones") must never
// become an apply bridge — only a quantifier-reference object marks these as
// plan-building requests.
const QUEUE_REF_PATTERNS: RegExp[] = [
  /\bqueue(?:ing)?\s+(?:up\s+)?(?:all(?:\s+of)?\s+)?(?:them|these|those|everything)\b/i,
  /\bqueue(?:ing)?\s+(?:up\s+)?(?:them|these|those|everything)\s+all\b/i,
  /\bqueue(?:ing)?\s+(?:up\s+)?all\b[^.?!]{0,30}?\b(jobs?|roles?|positions?|openings?|listings?|matches?|of\s+them)\b/i,
  /\bqueue(?:ing)?\s+(?:up\s+)?(?:the\s+)?ones?\b/i
].map((s) => new RegExp(s, 'i'));

/**
 * True when the message matches an explicit confirmation phrase. Only
 * meaningful while a destructive queue action is armed (the caller checks the
 * armed state) — "sure" in ordinary chat must stay normal LLM chat.
 */
export function matchesQueueConfirm(message: string): boolean {
  if (typeof message !== 'string') return false;
  return QUEUE_CONFIRM_PATTERNS.some((p) => p.test(message));
}

/**
 * Pure intent detector. Returns the routed pipeline ('search' | 'apply' |
 * 'match' | queue-management intents) or null for normal chat. Order matters:
 * 1. queue-management FIRST — a management verb aimed at the queue must act
 *    on queue state, never fetch jobs (search auto-enqueues) or start runs.
 * 2. apply/match are more specific than search, and a NEGATED apply
 *    ("don't apply to these jobs") must never route to the apply pipeline —
 *    it would start a run the user explicitly declined.
 */
export function detectJobIntent(message: string): JobIntent {
  if (typeof message !== 'string' || message.trim() === '') return null;
  // Issue #381: an exclusion clause ("apply to the queued jobs but do not
  // include Acme Corp") makes the loose negation span fire — "apply … not"
  // sits in one clause — so an explicit apply request was read as a refusal
  // and never reached the apply pipeline. The negation is a REFUSAL only when
  // it negates the apply/fill verb itself ("don't apply", "stop applying") or
  // when the message carries no exclusion at all; a parsed exclusion means the
  // negation scopes companies OUT of a requested run.
  const directApplyRefusal =
    /\b(?:do\s*not|don'?t|will\s+not|won'?t|never|stop|no\s+more)\b[^.?!]{0,15}?\b(?:apply(?:ing)?|fill(?:ing)?)\b/i.test(
      message
    );
  const hasExclusion =
    (parseJobScope(message)?.excluded.length ?? 0) > 0 ||
    // Issue #397: role/title exclusions ("but not the barista role") also
    // defeat the loose apply-negation span.
    (parseJobScope(message)?.excludedTitles.length ?? 0) > 0;
  const negatedApply = APPLY_NEGATION_PATTERNS.some((p) => p.test(message)) && (directApplyRefusal || !hasExclusion);
  if (QUEUE_CLEAR_PATTERNS.some((p) => p.test(message))) return 'queue-clear';
  if (QUEUE_STOP_PATTERNS.some((p) => p.test(message))) return 'queue-stop';
  if (QUEUE_REMOVE_FAILED_PATTERNS.some((p) => p.test(message))) return 'queue-remove-failed';
  if (QUEUE_INCLUDE_PATTERNS.some((p) => p.test(message))) return 'queue-include';
  if (!negatedApply) {
    // Issue #410: quantifier-reference queue phrasings ("queue all of them",
    // "queue them", "queue all the frontend jobs") bridge the displayed
    // results into a plan — the same user-initiated confirm "apply to the
    // best ones" (#379) is. Checked before FRESH/MATCH/APPLY/SEARCH, after
    // the queue-management intents above.
    if (QUEUE_REF_PATTERNS.some((p) => p.test(message))) return 'apply';
    // Issue #273: fresh asks are more specific than plain search — "find me
    // new matches" names freshness, not keywords. Checked before MATCH (the
    // "new matches" noun overlaps) and before SEARCH.
    if (FRESH_PATTERNS.some((p) => p.test(message))) return 'fresh';
    if (MATCH_PATTERNS.some((p) => p.test(message))) return 'match';
    if (APPLY_PATTERNS.some((p) => p.test(message))) return 'apply';
  }
  // Issue #375: informational/advice shapes never route to the keyword-search
  // pipeline — incidental "job search" phrasing inside an advice ask must
  // reach the LLM (CHAT/ASK), not the auto-enqueueing search pipeline.
  if (hasAdviceShape(message)) return null;
  if (SEARCH_PATTERNS.some((p) => p.test(message))) return 'search';
  return null;
}
