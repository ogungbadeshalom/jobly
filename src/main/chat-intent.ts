// Issue #560 — the conversational intent layer (core resolver).
// The chat composer hands every message here first. The resolver turns plain
// human phrasings ("apply to jobs for me", "that one", "remote only", "stop",
// "did it work?") into a structured ChatIntent the deterministic pipeline
// executes. The LLM only interprets what the deterministic patterns miss —
// every ACTION still goes through the pipeline with proof.

import { hasExclusionMarker, parseJobScope } from './intent-router';

export interface ChatQueueJob {
  jobId: string;
  title: string;
  company: string;
  source?: string;
  location?: string;
  salary?: number | null;
  fitScore?: number | null;
}

export type ChatFilter =
  | { kind: 'remoteOnly' }
  | { kind: 'excludeCompany'; company: string }
  | { kind: 'minSalary'; amount: number };

export type ChatIntent =
  | { kind: 'applyAll'; batch: number | null; filters: ChatFilter[] }
  | { kind: 'applyTargets'; targets: ChatQueueJob[]; phrase: string }
  | { kind: 'stopRun' }
  | { kind: 'skipCurrent' }
  | { kind: 'skipCompany'; company: string }
  | { kind: 'runStatus' }
  | { kind: 'savePreference'; filter: ChatFilter }
  | { kind: 'chat' };

export interface ChatIntentContext {
  /** The visible queue, in display order (fit-ranked). */
  queue?: ChatQueueJob[];
  /** The job the user is currently looking at / just picked ("that one"). */
  highlightedJobId?: string | null;
  /** The row the run is currently working ("skip this one"). */
  current?: ChatQueueJob | null;
  /** How many applications a bare command means when no number is given. */
  defaultBatch?: number;
}

export interface ChatIntentOptions {
  /** The existing llmCall seam (makeLlmCall) — used only when the deterministic patterns miss. */
  llm?: (prompt: string) => Promise<string>;
}

const DEFAULT_BATCH = 10;

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const COMPANY_NAME = String.raw`([A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*)?)`;

/** "always remote only", "never apply to Amazon", "from now on remote only" */
function hasPersistenceMarker(message: string): boolean {
  return /\b(?:always|never|from\s+now\s+on)\b/i.test(message);
}

/** Pulls "not Amazon" / "no Amazon" / "except Amazon" / "avoid Amazon" exclusions. */
function extractOneShotExclusions(message: string): string[] {
  const re = new RegExp(
    String.raw`\b(?:not|no|except|avoid)\s+(?:applying\s+to\s+)?(?:to\s+)?` + COMPANY_NAME,
    'gi',
  );
  const found: string[] = [];
  for (const m of message.matchAll(re)) {
    const company = cleanCompany(m[1]);
    if (company) found.push(company);
  }
  return found;
}

/** Pulls "stop applying to Amazon" / "skip applying to Amazon" exclusions (these persist). */
function extractStopApplyingExclusions(message: string): string[] {
  const re = new RegExp(
    String.raw`\b(?:stop|skip)\s+(?:applying\s+to|to)\s+` + COMPANY_NAME,
    'gi',
  );
  const found: string[] = [];
  for (const m of message.matchAll(re)) {
    const company = cleanCompany(m[1]);
    if (company) found.push(company);
  }
  return found;
}

function cleanCompany(raw: string): string {
  const trimmed = raw.trim().replace(/[.,!?]+$/, '');
  const lower = trimmed.toLowerCase();
  // Guard against grabbing non-company words after the trigger.
  const stopWords = ['jobs', 'job', 'roles', 'role', 'positions', 'position', 'me', 'it', 'that', 'this', 'them'];
  if (stopWords.includes(lower)) return '';
  return trimmed;
}

/** "over 80k", "above $80,000", "80k+", "at least 80,000" → 80000 */
function extractMinSalary(message: string): number | null {
  const kForm = /\b(?:over|above|at\s+least|min(?:imum)?)\s+\$?\s*(\d+(?:,\d+)?)\s*k\b/i.exec(message);
  const plusForm = /\$?\s*(\d+)\s*k\s*\+/i.exec(message);
  const fullForm = /\b(?:over|above|at\s+least|min(?:imum)?)\s+\$\s*(\d{1,3}(?:,\d{3})+|\d{4,})\b/i.exec(message);
  const raw = kForm?.[1] ?? fullForm?.[1] ?? null;
  if (raw) {
    const amount = Number(raw.replace(/,/g, ''));
    if (Number.isFinite(amount)) {
      return kForm ? amount * 1000 : amount;
    }
  }
  if (plusForm) {
    const amount = Number(plusForm[1]);
    if (Number.isFinite(amount)) return amount * 1000;
  }
  return null;
}

/** With an always/never marker present, "apply to Amazon" names the excluded company. */
function looseExclusionAfterMarker(message: string): ChatFilter | null {
  const re = new RegExp(String.raw`\b(?:applying\s+to|to)\s+` + COMPANY_NAME, 'i');
  const m = re.exec(message);
  const company = m ? cleanCompany(m[1]) : '';
  return company ? { kind: 'excludeCompany', company } : null;
}

function extractFilters(message: string): ChatFilter[] {
  const filters: ChatFilter[] = [];
  if (/\bremote\b|work\s+from\s+home|\bwfh\b/i.test(message)) {
    filters.push({ kind: 'remoteOnly' });
  }
  for (const company of extractOneShotExclusions(message)) {
    filters.push({ kind: 'excludeCompany', company });
  }
  const minSalary = extractMinSalary(message);
  if (minSalary !== null) {
    filters.push({ kind: 'minSalary', amount: minSalary });
  }
  return filters;
}

/** "apply to 5 jobs", "apply to three jobs" → 5 / 3. Salary numbers ("over 80k") never count. */
function extractBatch(message: string): number | null {
  const re =
    /\bapply(?:ing)?\s+(?:to\s+|for\s+)?(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:more\s+)?(?:jobs?|roles?|positions?|applications|of\s+them)\b/i;
  const m = re.exec(message);
  if (!m) return null;
  const n = Number(m[1]) || NUMBER_WORDS[m[1].toLowerCase()];
  return Number.isFinite(n) && n >= 1 ? n : null;
}

function extractNumberWord(message: string, word: string): number | null {
  const re = new RegExp(String.raw`\b(?:the\s+first|first)\s+(${word})\b`, 'i');
  const m = re.exec(message);
  if (!m) return null;
  const n = Number(m[1]) || NUMBER_WORDS[m[1].toLowerCase()];
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/** "the Google one", "the Stripe one and the Linear one" → company terms in mention order. */
function extractCompanyRefs(message: string): string[] {
  const re = /\bthe\s+([A-Za-z0-9&'.-]+)\s+ones?\b/gi;
  const terms: string[] = [];
  for (const m of message.matchAll(re)) terms.push(m[1]);
  return terms;
}

function hasApplyVerb(message: string): boolean {
  return /\bapply(?:ing)?\b/i.test(message);
}

function findInQueue(queue: ChatQueueJob[], term: string): ChatQueueJob | undefined {
  const needle = term.toLowerCase();
  return queue.find((j) => j.company.toLowerCase().includes(needle));
}

export async function resolveChatIntent(
  message: string,
  ctx: ChatIntentContext = {},
  opts: ChatIntentOptions = {},
): Promise<ChatIntent> {
  const text = message.trim();
  const filters = extractFilters(text);

  // "never apply to Amazon" / "stop applying to Amazon" / "always remote only" — persist.
  const stopApplying = extractStopApplyingExclusions(text);
  if (stopApplying.length > 0) {
    return { kind: 'savePreference', filter: { kind: 'excludeCompany', company: stopApplying[0] } };
  }
  if (hasPersistenceMarker(text)) {
    const preferenceFilter = filters[0] ?? looseExclusionAfterMarker(text);
    if (preferenceFilter) {
      return { kind: 'savePreference', filter: preferenceFilter };
    }
  }

  // Mid-run control.
  if (/\b(?:not|skip)\s+(?:that|this)\s+company\b/i.test(text)) {
    return { kind: 'skipCompany', company: ctx.current?.company ?? '' };
  }
  if (/^\s*(?:please\s+)?stop(?:\s+(?:the\s+)?(?:run|applying|it|everything))?\s*[.!?]*\s*$/i.test(text)) {
    return { kind: 'stopRun' };
  }
  if (/\b(?:skip|pass)\s+(?:this|that|it)\b/i.test(text) || /\bnot\s+(?:this|that)\s+one\b/i.test(text)) {
    return { kind: 'skipCurrent' };
  }

  // Plain-words follow-ups.
  if (isRunStatusQuestion(text)) {
    return { kind: 'runStatus' };
  }

  const queue = ctx.queue ?? [];

  // Implied references ("that one", "the Google one", "the first three").
  if (hasApplyVerb(text)) {
    const targets = resolveTargets(text, ctx, queue);
    if (targets.length > 0) {
      const phrase = text.replace(/^apply\s+to\s+/i, '').replace(/[.!?]+$/, '') || 'the jobs you picked';
      return { kind: 'applyTargets', targets, phrase };
    }
  }

  // The bare command and its variants.
  if (hasApplyVerb(text) && isApplyAll(text)) {
    return { kind: 'applyAll', batch: extractBatch(text), filters };
  }

  // Nothing deterministic matched — the LLM interprets (or stays chat).
  if (opts.llm) {
    return resolveWithLlm(text, ctx, opts.llm);
  }
  return { kind: 'chat' };
}

function isRunStatusQuestion(text: string): boolean {
  return (
    /^did\s+(?:it|you|things?)\s+(?:work|go(?:\s+through)?|finish)\s*\??$/i.test(text) ||
    /^how\s+did\s+it\s+go\s*\??$/i.test(text) ||
    /^any\s+luck\s*\??$/i.test(text) ||
    /^what\s+happened\s*\??$/i.test(text)
  );
}

function isApplyAll(text: string): boolean {
  if (/\bfor\s*me\b/i.test(text)) return true;
  if (/\b(?:jobs?|roles?|positions?|applications)\b/i.test(text)) return true;
  if (/\b(?:start|begin)\s+applying\b/i.test(text)) return true;
  if (/^\s*(?:please\s+)?apply(?:\s+away)?\s*[.!]*\s*$/i.test(text)) return true;
  return false;
}

function resolveTargets(text: string, ctx: ChatIntentContext, queue: ChatQueueJob[]): ChatQueueJob[] {
  // "that one" / "this one" — the highlighted job, else the last visible row.
  if (/\b(?:that|this)\s+one\b/i.test(text)) {
    const picked = (ctx.highlightedJobId && queue.find((j) => j.jobId === ctx.highlightedJobId)) ||
      queue[queue.length - 1];
    return picked ? [picked] : [];
  }

  // "the first three" / "first 5" — the first N in visible order.
  const count = extractNumberWord(text, String.raw`\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve`);
  if (count !== null) {
    return queue.slice(0, count);
  }

  // "the Google one" / "the Stripe one and the Linear one" — company matches, queue order.
  const terms = extractCompanyRefs(text);
  if (terms.length > 0) {
    const wanted = new Set<string>();
    for (const term of terms) {
      const job = findInQueue(queue, term);
      if (job) wanted.add(job.jobId);
    }
    return queue.filter((j) => wanted.has(j.jobId));
  }

  return [];
}

// --- LLM assist -----------------------------------------------------------

const LLM_INTENT_PROMPT = `You parse a job-application chat message into strict JSON. Reply with ONLY the JSON object, no prose.

Kinds:
- {"kind":"applyAll","batch":number|null,"filters":Filter[]} — apply for the user generally
- {"kind":"applyTargets","targets":["jobId"]} — apply to specific jobs from the queue
- {"kind":"stopRun"} — stop the current run
- {"kind":"skipCurrent"} — skip the job currently being worked
- {"kind":"skipCompany","company":"..."} — skip the whole company of the current job
- {"kind":"runStatus"} — asking whether the applications worked
- {"kind":"savePreference","filter":Filter} — a standing rule ("always...", "never...")
- {"kind":"chat"} — anything else

Filter shapes: {"kind":"remoteOnly"} | {"kind":"excludeCompany","company":"..."} | {"kind":"minSalary","amount":number}

Queue (jobId — company — title):
QUEUE_SUMMARY

Message: "MESSAGE"

JSON:`;

function resolveWithLlm(
  text: string,
  ctx: ChatIntentContext,
  llm: (prompt: string) => Promise<string>,
): Promise<ChatIntent> {
  const queue = ctx.queue ?? [];
  const summary =
    queue.length > 0
      ? queue.map((j) => `${j.jobId} — ${j.company} — ${j.title}`).join('\n')
      : '(empty)';
  const prompt = LLM_INTENT_PROMPT.replace('QUEUE_SUMMARY', summary).replace('MESSAGE', text);
  return llm(prompt)
    .then((raw) => parseLlmIntent(raw, ctx))
    .catch(() => ({ kind: 'chat' }) as ChatIntent);
}

function parseLlmIntent(raw: string, ctx: ChatIntentContext): ChatIntent {
  let parsed: unknown;
  try {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end <= start) return { kind: 'chat' };
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return { kind: 'chat' };
  }
  if (typeof parsed !== 'object' || parsed === null) return { kind: 'chat' };
  const obj = parsed as Record<string, unknown>;
  const kind = obj.kind;

  if (kind === 'stopRun' || kind === 'skipCurrent' || kind === 'runStatus' || kind === 'chat') {
    return { kind } as ChatIntent;
  }
  if (kind === 'skipCompany') {
    const company = typeof obj.company === 'string' ? obj.company.slice(0, 120) : '';
    return { kind: 'skipCompany', company };
  }
  if (kind === 'applyAll' || kind === 'savePreference') {
    const filter = parseFilter(obj.filter ?? (Array.isArray(obj.filters) ? obj.filters[0] : undefined));
    if (kind === 'savePreference') {
      return filter ? { kind: 'savePreference', filter } : ({ kind: 'chat' } as ChatIntent);
    }
    const batch =
      obj.batch === null || obj.batch === undefined
        ? null
        : Number.isInteger(obj.batch) && (obj.batch as number) >= 1 && (obj.batch as number) <= 1000
          ? (obj.batch as number)
          : null;
    const filters = Array.isArray(obj.filters)
      ? obj.filters.map(parseFilter).filter((f): f is ChatFilter => f !== null)
      : filter
        ? [filter]
        : [];
    return { kind: 'applyAll', batch, filters };
  }
  if (kind === 'applyTargets') {
    const queue = ctx.queue ?? [];
    const ids = Array.isArray(obj.targets) ? obj.targets.filter((t): t is string => typeof t === 'string') : [];
    const targets = ids
      .map((id) => queue.find((j) => j.jobId === id))
      .filter((j): j is ChatQueueJob => Boolean(j));
    if (targets.length === 0) return { kind: 'chat' };
    return { kind: 'applyTargets', targets, phrase: 'the jobs you picked' };
  }
  return { kind: 'chat' };
}

function parseFilter(raw: unknown): ChatFilter | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const f = raw as Record<string, unknown>;
  if (f.kind === 'remoteOnly') return { kind: 'remoteOnly' };
  if (f.kind === 'excludeCompany' && typeof f.company === 'string' && f.company.trim()) {
    return { kind: 'excludeCompany', company: f.company.trim().slice(0, 120) };
  }
  if (f.kind === 'minSalary') {
    const amount = Number(f.amount);
    if (Number.isFinite(amount) && amount >= 0 && amount <= 10_000_000) {
      return { kind: 'minSalary', amount: Math.round(amount) };
    }
  }
  return null;
}

/**
 * True when the intent layer routes the message into the apply pipeline:
 * the bare command (applyAll) or an implied reference (applyTargets).
 * Control/status/preference/chat messages never route here. Reference
 * resolution needs the visible queue — pass the shell's intent context.
 */
export async function routesToApplyIntent(
  text: string,
  ctx: ChatIntentContext = {}
): Promise<boolean> {
  const intent = await resolveChatIntent(text, ctx, {});
  return intent.kind === 'applyAll' || intent.kind === 'applyTargets';
}

// --- The bare command (issue #560 angle 1) ---------------------------------

/** How many applications a bare command means when no number is given. */
export const BARE_APPLY_BATCH = 10;

const COMMON_CAPS = new Set([
  'I', "I'm", "I'll", "I've", "I'd",
  'Please', 'Hey', 'Hi', 'Hello', 'OK', 'Okay',
  'Also', 'And', 'But', 'So', 'Now', 'Then', 'Always', 'Never',
  'Remote', 'Yes', 'No', 'Thanks', 'Thank', 'Please', 'Just', 'Really'
]);

/** A capitalized word past the sentence start likely names a company — a
 * specific instruction, not the bare command (fail-closed). */
function hasProperNounSignal(text: string): boolean {
  const tokens = text.trim().split(/\s+/);
  for (let i = 1; i < tokens.length; i++) {
    const word = tokens[i].replace(/[.,!?;:]+$/, '');
    if (/^[A-Z][a-zA-Z&'.-]+$/.test(word) && !COMMON_CAPS.has(word)) return true;
  }
  return false;
}

/**
 * True when the message is the conversational bare command ("apply to jobs
 * for me" and its natural variants): everything is inferred from the profile,
 * the default batch applies, and the run goes without the Proceed gate.
 * A message with a count, a filter, a company scope/exclusion, a specific
 * reference, or a named company is NOT bare — the existing scoped/gated
 * pipeline paths keep owning it.
 */
export async function isBareApplyCommand(text: string): Promise<boolean> {
  const intent = await resolveChatIntent(text, {}, {});
  if (intent.kind !== 'applyAll' || intent.batch !== null || intent.filters.length > 0) {
    return false;
  }
  if (hasExclusionMarker(text) || parseJobScope(text) !== null) return false;
  if (hasProperNounSignal(text)) return false;
  return true;
}

// --- The one-sentence plan ------------------------------------------------

export function planSentence(intent: ChatIntent, ctx: ChatIntentContext = {}): string {
  if (intent.kind === 'applyAll') {
    const count = intent.batch ?? ctx.defaultBatch ?? DEFAULT_BATCH;
    const remote = intent.filters.some((f) => f.kind === 'remoteOnly') ? 'remote ' : '';
    const rest = intent.filters
      .filter((f) => f.kind !== 'remoteOnly')
      .map(filterPhrase);
    const noun = rest.length > 0 ? `${remote}jobs, ${rest.join(', ')},` : `${remote}jobs`;
    return `I'll apply to ${count} ${noun} that fit your profile, then stop and report how it went.`;
  }
  if (intent.kind === 'applyTargets') {
    const companies = intent.targets.map((t) => t.company).join(', ');
    return `I'll apply to the ${intent.targets.length} jobs you picked (${companies}), then stop and report how it went.`;
  }
  return '';
}

function filterPhrase(filter: ChatFilter): string {
  switch (filter.kind) {
    case 'remoteOnly':
      return 'remote';
    case 'excludeCompany':
      return `not ${filter.company}`;
    case 'minSalary':
      return `over $${Math.round(filter.amount / 1000)}k`;
  }
}
