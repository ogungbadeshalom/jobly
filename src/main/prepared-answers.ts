/**
 * Issue #528 — Actify delta 1: the prepared-answer planner.
 *
 * The real delta from docs/RESEARCH-actify-form-fill-method.md §3.1: answers are
 * PRE-GENERATED as a complete per-job set BEFORE any fill, so the filler is a
 * deterministic executor — no per-field LLM improvisation mid-run, no cross-job
 * answer leak, and every unknown is surfaced as "ask/plan first" instead of a
 * guess. This module builds that complete prepared set in ONE pass.
 *
 * Resolution precedence (deterministic-first, matching Actify's job_answers.json):
 *   1. store   — the answer library / remembered answers (exact→best-effort).
 *   2. profile — name / first/last name / email / phone / location / linkedin…
 *   3. default — job-seeker-favorable preference defaults (travel, relocation…).
 *   4. draft   — ONE batched AI call for everything still unresolved.
 *   5. review  — signature/legal fields are never drafted; any gap the drafter
 *                cannot answer (declined / invalid) is "ask/plan first".
 *
 * Pure + dependency-injected so it is unit-testable without a network/page.
 */

import { classifyQuestion, isSignatureField, preferenceDefault } from './answer-draft';
import { deriveFirstLastName, type FormField, type ProfileData } from './field-mapping';

/** The status of a single prepared answer. */
export type PreparedStatus = 'resolved' | 'drafted';
/** One field's pre-decided answer. */
export interface PreparedAnswer {
  answer: string;
  status: PreparedStatus;
  /** The source: 'profile' | 'stored' | 'default' | 'draft'. */
  source: 'profile' | 'stored' | 'default' | 'draft';
  /** Source lines/fields that produced the answer (draft evidence / profile). */
  evidence: string[];
}

/** A question the fill must NOT answer automatically. */
export type HeldReason = 'signature' | 'ask';

/** A field offered to the AI drafter. Mirrors answer-draft's DraftFieldInput. */
export interface DraftField {
  id: string;
  label: string;
  questionClass: ReturnType<typeof classifyQuestion>;
  options?: string[];
}

/** Injected dependencies — the planner has no direct I/O. */
export interface PreparedPlannerDeps {
  profile: ProfileData;
  /** Resolve a stored answer (answer library / remembered answers). null when none. */
  resolveStored: (question: string) => string | null;
  /** ONE batched AI-draft call for the given fields. Returns validated drafts. */
  draft: (fields: DraftField[], sources: { profile: Record<string, unknown>; resumeText: string }) => Promise<{
    ok: boolean;
    drafts: Array<{ id: string; answer: string; evidence: string[] }>;
    error?: string;
  }>;
}

/** The complete prepared answer set for one job's form. */
export interface PreparedAnswerSet {
  /** Deterministic/drafted answers keyed by field id. */
  answers: Record<string, PreparedAnswer>;
  /** Field ids the fill must hold for human review (signature, or ask-first). */
  review: string[];
  /** Field ids the drafter was unable/refused to answer (ask/plan first). */
  askFirst: string[];
  /** Fields offered to the drafter (for journaling). */
  drafted: string[];
  /** True when the single draft call failed outright (graceful: gaps → review). */
  draftFailed: boolean;
  /** Bookkeeping: how many LLM draft calls were made (must be 0 or 1). */
  draftCalls: number;
}

const EMAIL_RE = /\bemail\b|e-?mail/i;
// `\btel\b` (not bare /tel/) so "Tell us…" (which contains "tel") is not mistaken
// for a phone field.
const PHONE_RE = /\bphone\b|mobile|\btelephone\b|\btel\b/i;
const LOCATION_RE = /location|city|country|address/i;
const FULL_NAME_RE = /full[\s_-]*name$|^name$|your[\s_-]*name$/i;

/** Whether any attribute (name/id/label) matches the regex — same shape as field-mapping. */
function anyAttr(field: Pick<FormField, 'nameAttr' | 'label' | 'id'>, re: RegExp): boolean {
  return re.test(field.nameAttr) || re.test(field.label) || re.test(field.id);
}

/**
 * Deterministic profile resolution for a field. Derives first/last name from
 * `name`, maps email/phone/location/linkedin/github/website by label. Returns
 * null when the profile has nothing for this field.
 */
export function profileValueForField(
  field: Pick<FormField, 'nameAttr' | 'label' | 'id'>,
  profile: ProfileData
): { value: string; source: 'profile' } | null {
  if (anyAttr(field, /^(first|given)[\s_-]*name$/i)) {
    const { firstName } = deriveFirstLastName(profile);
    if (firstName) return { value: firstName, source: 'profile' };
  }
  if (anyAttr(field, /^(last|surname|family)[\s_-]*name$/i)) {
    const { lastName } = deriveFirstLastName(profile);
    if (lastName) return { value: lastName, source: 'profile' };
  }
  const pairs: Array<[RegExp, string | undefined]> = [
    [FULL_NAME_RE, profile.name],
    [EMAIL_RE, profile.email],
    [PHONE_RE, profile.phone],
    [LOCATION_RE, profile.location],
    [/linkedin/i, profile.linkedin],
    [/github/i, profile.github],
    [/website|portfolio|blog|personal[\s_-]*(url|site)/i, profile.website],
  ];
  for (const [re, val] of pairs) {
    if (val && anyAttr(field, re)) return { value: val, source: 'profile' };
  }
  return null;
}

/** Build a drafter payload for a held-open question field. */
export function toDraftField(f: FormField): DraftField {
  const label = f.label || f.id;
  return {
    id: f.id,
    label,
    questionClass: classifyQuestion(label, f.options),
    options: f.options,
  };
}

/**
 * Build the COMPLETE prepared answer set for a job's scraped form fields in one
 * pass. Signature/legal fields are always held for review (never drafted). Each
 * true gap is drafted via a single batched LLM call; a gap the drafter cannot
 * answer is reported as ask-first (held for review), never improvised.
 */
export async function buildPreparedAnswerSet(
  fields: FormField[],
  deps: PreparedPlannerDeps
): Promise<PreparedAnswerSet> {
  const answers: Record<string, PreparedAnswer> = {};
  const review: string[] = [];
  const askFirst: string[] = [];
  const draftFields: FormField[] = [];
  const drafted: string[] = [];
  let draftCalls = 0;
  let draftFailed = false;

  const sourceFacts: Record<string, unknown> = {
    name: deps.profile.name ?? '',
    email: deps.profile.email ?? '',
    phone: deps.profile.phone ?? '',
    location: deps.profile.location ?? '',
  };

  for (const f of fields) {
    const label = f.label || f.id;
    const held: HeldReason = isSignatureField(label) ? 'signature' : 'ask';

    if (isSignatureField(label)) {
      review.push(f.id);
      continue;
    }

    // 1. stored answer library (exact → best-effort handled by caller's lookup)
    const stored = deps.resolveStored(label);
    if (stored !== null && stored.trim() !== '') {
      answers[f.id] = { answer: stored, status: 'resolved', source: 'stored', evidence: [] };
      continue;
    }

    // 2. profile facts (deterministic)
    const profile = profileValueForField(f, deps.profile);
    if (profile) {
      answers[f.id] = { answer: profile.value, status: 'resolved', source: profile.source, evidence: [] };
      continue;
    }

    // 3. preference default (deterministic — no LLM cost)
    if (held === 'ask') {
      const def = preferenceDefault(label);
      if (def) {
        answers[f.id] = { answer: def, status: 'resolved', source: 'default', evidence: [] };
        continue;
      }
    }

    // 4. pre-generation: batch this field for the ONE draft call
    draftFields.push(f);
  }

  if (draftFields.length > 0) {
    draftCalls = 1;
    const res = await deps.draft(draftFields.map(toDraftField), {
      profile: sourceFacts,
      resumeText: deps.profile.resumeText ?? '',
    });
    if (!res.ok) {
      draftFailed = true;
      for (const f of draftFields) {
        review.push(f.id);
        askFirst.push(f.id);
      }
    } else {
      const byId = new Map(res.drafts.map((d) => [d.id, d]));
      for (const f of draftFields) {
        const d = byId.get(f.id);
        if (d && d.answer.trim() !== '' && d.answer.length <= 500) {
          answers[f.id] = { answer: d.answer, status: 'drafted', source: 'draft', evidence: d.evidence };
          drafted.push(f.id);
        } else {
          // declined or invalid → ask/plan first
          review.push(f.id);
          askFirst.push(f.id);
        }
      }
    }
  }

  return { answers, review, askFirst, drafted, draftFailed, draftCalls };
}