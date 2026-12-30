/**
 * Issue #506 — the answer library's MISS PATH: when no stored answer
 * (settings C.Q / answer library) matches a form question, the AI drafts one
 * — typed by question class (text / yes-no / rating / currency / choice) —
 * from the stored profile facts + the parsed resume. Full-auto policy A:
 * including personal/legal facts, best-effort, everything logged, zero gate
 * stops on new questions.
 *
 * THE HARD CONSTRAINT — NO INVENTION (the same contract as the r42 resume
 * tailoring): every FACT in a drafted answer must trace to the stored
 * profile or the resume — enforced by the fact-token check, NOT trusted to
 * the prompt. Preference questions (travel, relocation, employment type,
 * availability, communication consent) are the exception: the owner's policy
 * grants job-seeker-favorable defaults when the sources are silent. Signature
 * / attestation / legal-agreement labels NEVER reach drafting — the AI never
 * signs anything.
 *
 * The LLM seam is the same injected prompt→string contract the field mapping
 * and the resume tailoring use (`llmCall`) — no new network stack.
 */

import { factTokens } from './resume-tailor';

export type QuestionClass = 'text' | 'yes-no' | 'rating' | 'currency' | 'choice';

export interface DraftFieldInput {
  id: string;
  /** The human question text (the label the review card shows). */
  question: string;
  questionClass: QuestionClass;
  /** Choice questions carry the form's option values. */
  options?: string[];
}

export interface DraftSources {
  profile: Record<string, unknown>;
  resumeText: string;
}

export interface DraftOutput {
  id: string;
  answer: string;
  /** The exact source lines/fields the draft used (logged in the journal). */
  evidence: string[];
  /** Issue #515: true when a CONTACT FACT (phone/email) had to be sourced
   * from the RESUME because the stored profile is silent — the value fills
   * (best-effort) but must NEVER be auto-learned: a wrong learned pair
   * poisons every future run. */
  aiInferred?: boolean;
}

export interface DraftResult {
  ok: boolean;
  drafts: DraftOutput[];
  error?: string;
}

const YES_RE = /^(yes\b|y\b)/i;
const NO_RE = /^(no\b|n\b)/i;

/** Classify a form question into one of the five drafting classes. The
 * form's own option list is the strongest signal, then an explicit numeric
 * scale (rating), then salary vocabulary (currency), then the yes/no
 * construction, then plain text. */
export function classifyQuestion(question: string, options?: string[]): QuestionClass {
  if (options && options.length >= 2) {
    const norm = options.map((o) => o.trim().toLowerCase());
    const yn =
      (norm.length === 2 && norm.includes('yes') && norm.includes('no')) ||
      norm.every((o) => o === 'yes' || o === 'no');
    return yn ? 'yes-no' : 'choice';
  }
  if (
    /(\b\d+\s*(?:[-–~]|to)\s*\d+\b)|(\bout of\s*\d+\b)|(\bon a scale\b)|(\bhow\s+(would|do|did)\b.*\b(rate|rating|rank|scale|proficien|fluent|level)\b)/i.test(
      question
    )
  ) {
    return 'rating';
  }
  if (/\b(salary|compensation|wage|expected pay|pay (range|rate))\b/i.test(question)) {
    return 'currency';
  }
  if (/^(are|is|am|do|does|did|have|has|had|can|could|will|would|should)\b/i.test(question)) {
    return 'yes-no';
  }
  return 'text';
}

/**
 * The labels whose "answer" is a legal act (signing / attesting / agreeing),
 * not a fact: the AI NEVER drafts those — they stay for the owner at the
 * review card. The rest of the old forbidden list (EEO, salary, work auth,
 * …) IS draftable under full-auto policy A ("including personal/legal
 * facts") — the no-invention rule keeps the AI from fabricating the facts it
 * lacks.
 */
export function isSignatureField(label: string): boolean {
  return /(\battest|\be-?sign|\bsign(ature|ing|ed)?\b|agree\s+to\s+the|terms\s+and\s+conditions|non[-\s]?disclosure|legal\s+agreement|non[-\s]?compete)/i.test(
    label
  );
}

/**
 * Job-seeker-favorable defaults for preference questions the sources don't
 * answer (the owner's policy A grant). Null = not a preference question.
 */
export function preferenceDefault(question: string): string | null {
  if (/travel\b/i.test(question)) return 'Yes, open to travel as required';
  if (/relocat/i.test(question)) return 'Yes, willing to relocate if required';
  if (/employment\s+type|work\s+type|contract\s+or\s+permanent|full[-\s]?or[-\s]?part/i.test(question)) {
    return 'Full-time';
  }
  if (/consent|\bsms\b|marketing\s+communication|contact(ed)?\s+(by|via)|subscribe/i.test(question)) {
    return 'Yes';
  }
  if (/when\s+(are|can)\s+you\s+(be\s+)?available|available\s+to\s+start|notice\s+period|start\s+date/i.test(question)) {
    return 'Available immediately';
  }
  if (/\b(hybrid|remote work|work from (home|office)|on-?site work)\b/i.test(question)) {
    return 'Open to the arrangement that works best for the team';
  }
  return null;
}

/** Build the batched drafting prompt. The no-invention rule is stated in the
 * prompt (the steering) AND enforced by the fact-token validator (the law). */
export function buildDraftPrompt(fields: DraftFieldInput[], sources: DraftSources): string {
  const lines = [
    'You answer job-application screening questions for the candidate. STRICT RULES:',
    '1. NEVER invent a fact. Use ONLY the PROFILE FACTS and RESUME below. If the sources do not establish the answer, reply "answer": "" (decline) — the question stays for human review. Declining is always acceptable; guessing is never acceptable.',
    '2. Preference questions (willing to travel, relocation, employment type, availability, communication/SMS consent, work arrangement) may use job-seeker-favorable defaults when the sources are silent: travel — "Yes, open to travel as required"; relocation — "Yes, willing to relocate if required"; employment type — "Full-time"; consent to be contacted — "Yes"; availability — "Available immediately"; work arrangement — "Open to the arrangement that works best for the team".',
    '3. NEVER sign or attest anything. If a question asks for a signature, an attestation, or a legal agreement, reply "answer": "" (decline).',
    '4. Reply ONLY a JSON array, one entry per question: [{"id": "<the id>", "answer": "<your answer>", "evidence": ["<the exact source lines/fields you used>"]}]',
    '5. Answer in the question class: yes-no → "Yes" or "No"; rating → a single number in the stated range; currency → an amount with its currency; choice → one of the listed options verbatim; text → one concise sentence.',
    '',
    'QUESTIONS:'
  ];
  for (const f of fields) {
    const opts = f.options && f.options.length > 0 ? ` options: ${f.options.join(' | ')}` : '';
    lines.push(`[id=${f.id}] (class=${f.questionClass}) ${f.question}${opts}`);
  }
  lines.push('', 'PROFILE FACTS: ' + JSON.stringify(sources.profile));
  lines.push('', 'RESUME:', sources.resumeText || '(no resume text available)');
  return lines.join('\n');
}

/** Pull the JSON array out of the model reply (fence-tolerant). Null when the
 * reply is not a JSON array at all. */
export function extractDraftArray(reply: string): unknown[] | null {
  const start = reply.indexOf('[');
  const end = reply.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(reply.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The no-invention check for a TEXT answer: every fact token (numbers,
 * hyphenated/tech terms, mid-sentence capitalized words) must appear in the
 * profile+resume corpus. Preference answers skip the trace — a preference is
 * not a biographical fact. */
function tracesToSources(answer: string, sources: DraftSources): boolean {
  const corpus = [JSON.stringify(sources.profile), sources.resumeText].join('\n');
  const available = new Set(factTokens(corpus));
  for (const t of factTokens(answer)) {
    if (!available.has(t)) return false;
  }
  return true;
}

/** Issue #515: contact-fact questions — phone/email. A draft for one of
 * these is a biographical fact the form will contact the candidate through:
 * a resume-sourced value is flagged ai-inferred and never auto-learned. */
export function isContactFactQuestion(question: string): boolean {
  return /\bphone\b|mobile|\btel\b|telefon|\be-?mail\b/i.test(question);
}

/** Issue #515: the persist-seam conflict guard. A draft that DIFFERS from the
 * owner's saved answer for the same question is a CONFLICT — the saved answer
 * is returned (the caller logs the flag and skips the auto-learn; the owner's
 * edit at the review card remains the only overwrite path). Null = no
 * conflict (no hit, empty draft, or identical values) — the normal learn. */
export function conflictingSavedAnswer(
  storeHit: string | null | undefined,
  draftAnswer: string
): string | null {
  const hit = (storeHit ?? '').trim();
  const draft = (draftAnswer ?? '').trim();
  if (hit === '' || draft === '' || hit === draft) return null;
  return hit;
}

/** Whether every fact token in the answer traces to the STORED PROFILE alone
 * (the resume excluded) — the profile is the candidate's curated contact
 * truth; the resume text is not (stale numbers, dead addresses). */
function tracesToProfileOnly(answer: string, profile: Record<string, unknown>): boolean {
  const available = new Set(factTokens(JSON.stringify(profile)));
  const tokens = factTokens(answer);
  if (tokens.length === 0) return false;
  for (const t of tokens) {
    if (!available.has(t)) return false;
  }
  return true;
}

/** Normalize + validate ONE drafted answer against its class. Null = drop
 * (invalid, invented, or declined). */
function validateDraftAnswer(
  raw: string,
  f: DraftFieldInput,
  sources: DraftSources
): string | null {
  const answer = raw.trim();
  if (answer === '' || answer.length > 500) return null;
  const preference = preferenceDefault(f.question) !== null;
  switch (f.questionClass) {
    case 'yes-no': {
      if (YES_RE.test(answer)) return 'Yes';
      if (NO_RE.test(answer)) return 'No';
      return null;
    }
    case 'rating': {
      if (!/^\d{1,3}$/.test(answer)) return null;
      const n = Number(answer);
      const range = f.question.match(/(\d+)\s*(?:[-–~]|to)\s*(\d+)/);
      if (range) {
        const lo = Number(range[1]);
        const hi = Number(range[2]);
        if (n < Math.min(lo, hi) || n > Math.max(lo, hi)) return null;
      }
      return answer;
    }
    case 'currency': {
      if (!/\d/.test(answer)) return null;
      return answer;
    }
    case 'choice': {
      if (!f.options || f.options.length === 0) return null;
      const hit = f.options.find((o) => o.trim().toLowerCase() === answer.toLowerCase());
      return hit ?? null;
    }
    case 'text': {
      if (preference) return answer;
      return tracesToSources(answer, sources) ? answer : null;
    }
  }
}

/** Parse the model's batched reply into validated per-field drafts. Malformed
 * replies and every invalid entry drop out — the caller treats a missing
 * draft as "leave for the review card". */
export function parseDraftReply(
  reply: string,
  fields: DraftFieldInput[],
  sources: DraftSources
): DraftOutput[] {
  const arr = extractDraftArray(reply);
  if (!arr) return [];
  const byId = new Map<string, { answer?: unknown; evidence?: unknown }>();
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { id?: unknown; answer?: unknown; evidence?: unknown };
    if (typeof e.id === 'string') byId.set(e.id, e);
  }
  const drafts: DraftOutput[] = [];
  for (const f of fields) {
    const e = byId.get(f.id);
    if (!e || typeof e.answer !== 'string') continue;
    const answer = validateDraftAnswer(e.answer, f, sources);
    if (answer === null) continue;
    const evidence = Array.isArray(e.evidence)
      ? e.evidence.filter((x): x is string => typeof x === 'string')
      : [];
    // Issue #515: a contact fact that traces only to the resume (the stored
    // profile is silent) is ai-inferred — it fills but never auto-learns.
    const aiInferred =
      isContactFactQuestion(f.question) && !tracesToProfileOnly(answer, sources.profile);
    drafts.push({ id: f.id, answer, evidence, ...(aiInferred ? { aiInferred: true } : {}) });
  }
  return drafts;
}

/** Issue #506: the owner's edit of an AI-drafted answer WINS — at submit
 * time this picks the drafts the owner actually changed (non-empty and
 * different from the draft) so the library entry the draft wrote is
 * overwritten with the owner's text. Cleared inputs and untouched drafts
 * never override. */
export function ownerEditedDrafts(
  drafted: Array<{ id: string; label: string; value: string }>,
  answers: Record<string, string>
): Array<{ question: string; answer: string }> {
  return drafted
    .filter((d) => {
      const a = answers[d.id];
      return typeof a === 'string' && a.trim() !== '' && a.trim() !== d.value.trim();
    })
    .map((d) => ({ question: d.label, answer: (answers[d.id] ?? '').trim() }));
}

/** The drafting entry: one batched LLM call for all the missed questions.
 * Any failure (network, gateway, malformed reply) → {ok: false} — the caller
 * leaves those questions for the review card (graceful degradation, never a
 * crash, never a wedge). */
export async function draftAnswers(
  fields: DraftFieldInput[],
  sources: DraftSources,
  llm: (prompt: string) => Promise<string>
): Promise<DraftResult> {
  if (fields.length === 0) return { ok: true, drafts: [] };
  try {
    const reply = await llm(buildDraftPrompt(fields, sources));
    const arr = extractDraftArray(reply);
    if (!arr) {
      return { ok: false, drafts: [], error: 'the drafting reply was not the expected JSON array' };
    }
    return { ok: true, drafts: parseDraftReply(reply, fields, sources) };
  } catch (err) {
    return { ok: false, drafts: [], error: String((err as Error).message ?? err) };
  }
}
