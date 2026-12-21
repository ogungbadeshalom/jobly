/**
 * TIER 2 MAPPER — apply-agent v2 (final architecture)
 *
 * Spec: "TIER 2: for fields Tier 1 cannot match, ONE deepseek/GLM call with
 * the profile context + answer bank, JSON-schema output (field ID → value),
 * temperature 0. Max ~3 LLM calls per job."
 *
 * SECURITY (binding): page text is untrusted. The model never sees raw page
 * HTML beyond field labels, and its output is constrained to:
 *   - keys: field IDs that were actually sent in the prompt
 *   - values: keys into the value allowlist (profile values + answer-bank
 *     answers) — never free text. Anything else is rejected and reported.
 */

import { resolveLlmGatewayUrl, LLM_MODEL, getApiKey, isDirectDevMode } from './config';

/** Max LLM calls per job (Tier 2 + Tier 3 retry share this budget). */
export const MAX_LLM_CALLS_PER_JOB = 3;

/** Mutable per-job counter the agent resets between jobs. */
export class LlmCallBudget {
  private spent = 0;
  constructor(private max: number = MAX_LLM_CALLS_PER_JOB) {}
  /** True if another call is permitted. */
  allow(): boolean {
    return this.spent < this.max;
  }
  spend(): void {
    this.spent++;
  }
  reset(): void {
    this.spent = 0;
  }
  used(): number {
    return this.spent;
  }
}

/** Minimal field shape Tier 2 consumes (subset of FormField). */
export interface MapperField {
  id: string;
  label: string;
  type: string;
}

/** Value allowlist: profile-derived values + answer-bank answers. */
export type ValueAllowlist = Record<string, string>;

/** Build the allowlist from a profile + learned answers. */
export function buildValueAllowlist(
  profile: import('./field-mapping').ProfileData,
  answers: Record<string, string>,
): ValueAllowlist {
  const allow: ValueAllowlist = {};
  const push = (k: string, v: unknown) => {
    if (typeof v === 'string' && v.trim() !== '') allow[k] = v.trim();
  };
  push('first_name', resolveProfileValue('first_name', profile) ?? undefined);
  push('last_name', resolveProfileValue('last_name', profile) ?? undefined);
  push('full_name', profile.name);
  push('email', profile.email);
  push('phone', profile.phone);
  push('location', profile.location);
  push('linkedin', profile.linkedin);
  push('github', profile.github);
  push('website', profile.website);
  if (profile.title) push('title', profile.title);
  if (profile.summary) push('summary', profile.summary);
  for (const [q, a] of Object.entries(answers)) {
    if (typeof a === 'string' && a.trim() !== '') push(q, a);
  }
  return allow;
}

/** Resolve a profile key to a value, deriving first/last from full name. */
export function resolveProfileValue(
  key: string,
  profile: import('./field-mapping').ProfileData,
): string | null {
  const splitName = (): { first: string; last: string } => {
    const parts = (profile.name ?? '').trim().split(/\s+/).filter(Boolean);
    return { first: parts[0] ?? '', last: parts.slice(1).join(' ') };
  };
  switch (key) {
    case 'first_name': {
      const v = profile.firstName?.trim() || splitName().first;
      return v || null;
    }
    case 'last_name': {
      const v = profile.lastName?.trim() || splitName().last;
      return v || null;
    }
    default: {
      const v = (profile as unknown as Record<string, unknown>)[key];
      return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
    }
  }
}

/**
 * PR-D — closed vocabulary. The model may only name profile keys or decline:
 *   { "<field id>": { kind: 'FILL', profile_key } | { kind: 'ASK_USER' } | { kind: 'SKIP' } }
 * Raw values never pass; anything schema-invalid resolves to ASK_USER.
 */
export type ClosedVocabAction =
  | { kind: 'FILL'; profile_key: string }
  | { kind: 'ASK_USER' }
  | { kind: 'SKIP' };

/**
 * PR-D never-auto-answer list. These map to ASK_USER unless the user
 * explicitly confirmed the corresponding profile field for auto-fill
 * (`confirmedForAutoFill`, default off — mere presence is not consent).
 */
const FORBIDDEN_RE = new RegExp(
  [
    'eeo', 'self[-\\s]?iden', 'race', 'ethnicit', 'hispanic', 'latino', 'gender', 'veteran',
    'disability', 'sexual[-\\s]?orientation', 'he[-\\s]?she[-\\s]?they\\s+identify',
    'salary', 'compensation', 'pay\\s+(range|expect|rate)', 'wage',
    'work\\s+authoriz', 'authoriz\\w*\\s+to\\s+work', 'legally\\s+authoriz', 'sponsorship', 'sponsor\\s',
    'visa\\s+(sponsor|status)', 'right\\s+to\\s+work',
    'relocat', 'willing\\s+to\\s+move', 'criminal', 'felony', 'convict', 'arrest', 'background\\s+check',
    'attest', '\\bsign(ature|ing|ed)?\\b', 'e-?sign', 'agree\\s+to\\s+the', 'terms\\s+and\\s+conditions',
    'non[-\\s]?disclosure',
    'legal\\s+agreement', 'non[-\\s]?compete',
  ].join('|'),
  'i',
);

export function isForbiddenField(label: string): boolean {
  return FORBIDDEN_RE.test(label);
}

/** Profile fields gated behind explicit user confirmation (PR-D). */
export function isUnconfirmedForbiddenKey(
  profileKey: string,
  profile: Record<string, unknown>,
): boolean {
  const flag = (profile as { confirmedForAutoFill?: Record<string, unknown> })
    .confirmedForAutoFill?.[profileKey];
  return flag !== true;
}

export interface ClosedVocabParseOpts {
  profileKeys: Set<string>;
  /** When given, forbidden labels force ASK_USER regardless of model output. */
  fieldLabels?: Record<string, string>;
  /** When given, a FILL of a forbidden-profile key requires user confirmation. */
  profile?: Record<string, unknown>;
}

/**
 * Parse the model response into per-field actions. Every field id we sent
 * appears exactly once in the result; anything invalid → ASK_USER.
 */
export function parseClosedVocab(
  sentIds: string[],
  raw: unknown,
  opts: ClosedVocabParseOpts,
): Record<string, ClosedVocabAction> {
  const out: Record<string, ClosedVocabAction> = {};
  const parsed =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  for (const id of sentIds) {
    let a: ClosedVocabAction = { kind: 'ASK_USER' };
    const entry = parsed?.[id];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const kind = (entry as Record<string, unknown>).kind;
      if (kind === 'SKIP') a = { kind: 'SKIP' };
      else if (kind === 'ASK_USER') a = { kind: 'ASK_USER' };
      else if (kind === 'FILL') {
        const key = (entry as Record<string, unknown>).profile_key;
        if (typeof key === 'string' && opts.profileKeys.has(key)) {
          a = { kind: 'FILL', profile_key: key };
        }
      }
    }
    // b: never-auto-answer wins over any model output — including FILL.
    const label = opts.fieldLabels?.[id];
    if (a.kind === 'FILL' && label !== undefined && isForbiddenField(label)) {
      a = { kind: 'ASK_USER' };
    }
    if (
      a.kind === 'FILL' &&
      opts.profile &&
      isUnconfirmedForbiddenKey(a.profile_key, opts.profile)
    ) {
      a = { kind: 'ASK_USER' };
    }
    out[id] = a;
  }
  return out;
}

export interface Tier2Result {
  /** field id → concrete value (already resolved from the allowlist). */
  mappings: Record<string, string>;
  /** field ids whose model output was rejected by the security filter. */
  rejected: string[];
  /** True when the budget blocked the call entirely. */
  skipped: boolean;
}

/** The LLM call shape — injectable for tests, real impl at the bottom. */
export type LlmCallFn = (prompt: string) => Promise<string>;

/**
 * Map unmatched fields in ONE LLM call. Values come only from the allowlist.
 */
export async function mapUnmatched(
  fields: MapperField[],
  allowlist: ValueAllowlist,
  callLLM: LlmCallFn,
  budget: LlmCallBudget,
): Promise<Tier2Result> {
  const result: Tier2Result = { mappings: {}, rejected: [], skipped: false };
  if (fields.length === 0) return result;
  if (!budget.allow()) {
    result.skipped = true;
    return result;
  }

  const fieldList = fields
    .map((f) => `- id: ${JSON.stringify(f.id)} | label: ${JSON.stringify(f.label)} | type: ${f.type}`)
    .join('\n');
  const valueKeys = Object.keys(allowlist)
    .map((k) => JSON.stringify(k))
    .join(', ');
  const prompt = [
    'You are filling a job application form. For each field below, choose the',
    'best value key from the allowed value keys. Output ONLY JSON of the form',
    '{"<field id>": "<value key>"}. Use a value key ONLY if it truly answers',
    'the field; omit the field otherwise. No prose.',
    '',
    'FIELDS:',
    fieldList,
    '',
    'ALLOWED VALUE KEYS:',
    valueKeys,
  ].join('\n');

  budget.spend();
  let raw: string;
  try {
    raw = await callLLM(prompt);
  } catch {
    return result; // LLM failure degrades to "unmapped", never throws
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFence(raw));
  } catch {
    return result; // malformed output → reject everything
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return result;

  const sentIds = new Set(fields.map((f) => f.id));
  for (const [fieldId, valueKey] of Object.entries(parsed as Record<string, unknown>)) {
    // Security: field id must be one we sent; value must be an allowlist key.
    if (!sentIds.has(fieldId)) {
      result.rejected.push(fieldId);
      continue;
    }
    if (typeof valueKey !== 'string' || !(valueKey in allowlist)) {
      result.rejected.push(fieldId);
      continue;
    }
    result.mappings[fieldId] = allowlist[valueKey];
  }
  return result;
}

/** Strip a ```json fence if the model wrapped its output. */
export function stripFence(raw: string): string {
  const t = raw.trim();
  const m = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1] : t;
}

/**
 * PR-D2: the closed-vocabulary prompt — the model may only name profile keys
 * or decline (ASK_USER/SKIP); raw values are never an option.
 */
export function closedVocabPrompt(fields: MapperField[], profileKeys: Set<string>): string {
  const fieldList = fields
    .map((f) => `- id: ${JSON.stringify(f.id)} | label: ${JSON.stringify(f.label)} | type: ${f.type}`)
    .join('\n');
  const keys = [...profileKeys].map((k) => JSON.stringify(k)).join(', ');
  return [
    'You are filling a job application form. For each field below, choose ONE action.',
    'Output ONLY JSON of the form {"<field id>": ACTION} where ACTION is exactly one of:',
    '{"kind":"FILL","profile_key":"<key>"} | {"kind":"ASK_USER"} | {"kind":"SKIP"}.',
    'profile_key MUST be one of the allowed keys below; NEVER output a raw value.',
    'Use SKIP only for upload/attachment fields. No prose.',
    '',
    'FIELDS:',
    fieldList,
    '',
    'ALLOWED PROFILE KEYS:',
    keys,
  ].join('\n');
}

/**
 * Real LLM call: non-streaming chat completion, temperature 0, JSON output —
 * same endpoint/client family as llm.ts but a single blocking request.
 * Locate-model split (PR #204): `opts.model` overrides the request's model —
 * callers pass resolveLocateModel() so a flash-class grounding model can
 * serve locate calls while the heavy model stays for planning. Unset → the
 * current single-model behavior, byte-for-byte.
 */
export function makeLlmCall(opts: { fetchImpl?: typeof fetch; model?: string } = {}): LlmCallFn {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const model = opts.model ?? LLM_MODEL;
  return async (prompt: string) => {
    // v0.3.1 gateway model: engraved gateway injects the key server-side; a
    // key is only sent in direct-dev mode (see llm.ts).
    const directDev = isDirectDevMode();
    const apiKey = directDev ? getApiKey() : undefined;
    const res = await fetchImpl(`${resolveLlmGatewayUrl()}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        stream: false,
      }),
    });
    if (!res.ok) {
      if (res.status === 429) {
        throw new Error('Tier 2 LLM request rate-limited (429) — retryable');
      }
      throw new Error(`Tier 2 LLM request failed with HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return payload?.choices?.[0]?.message?.content ?? '';
  };
}
