/**
 * TIER 1 MATCHER — apply-agent v2 (PR 3)
 *
 * Spec: "TIER 1: rule + bge-m3 embedding match of field label → profile key
 * for standard fields. No LLM."
 *
 * Two layers, in order:
 *  1. Rule matcher — exact/alias table for standard fields
 *     (first_name, last_name, full_name, email, phone, linkedin, github,
 *     website, location, address, resume). Label resolution uses the
 *     extractor's output: label, nameAttr, id, ariaLabel, placeholder.
 *  2. bge-m3 embedding matcher — for labels the rules miss, embed the field
 *     label and the candidate profile keys via the freeinference bge-m3
 *     endpoint (same OpenAI-compatible /embeddings shape as the chat API in
 *     llm.ts) and match by cosine similarity above a threshold. Embeddings
 *     are free.
 *
 * Output: field ID → { profileKey | null, confidence, source: 'rule' |
 * 'embedding' | 'unmatched' }. Pure TypeScript; tests inject a mock embed fn.
 */

import { resolveLlmGatewayUrl, getApiKey, isDirectDevMode } from './config';

export const MATCH_THRESHOLD = 0.75;
export const EMBEDDING_MODEL = 'bge-m3';

/** Keys this tier can emit (subset used by the standard-field table). */
export type ProfileKey =
  | 'first_name'
  | 'last_name'
  | 'full_name'
  | 'email'
  | 'phone'
  | 'linkedin'
  | 'github'
  | 'website'
  | 'location'
  | 'address'
  | 'resume';

/** Field shape the tier-1 matcher consumes (subset of ExtractedField). */
export interface MatcherField {
  id: string;
  label: string;
  nameAttr: string | null;
  ariaLabel: string | null;
  placeholder: string | null;
  type: string;
}

export interface FieldMapping {
  profileKey: ProfileKey | null;
  /** 0–1. Rules: 1. Embedding: cosine similarity. Unmatched: 0. */
  confidence: number;
  source: 'rule' | 'embedding' | 'unmatched' | 'cq';
  /**
   * C.Q tier (approve-inverted/C.Q feature): when the field's question text
   * matches a user-entered C.Q ("Commonly Asked Questions") pair, the user's
   * stored answer. Present only when source === 'cq'.
   */
  cqAnswer?: string;
}

export interface MatchResult {
  mappings: Record<string, FieldMapping>;
}

export type EmbedFn = (texts: string[]) => Promise<number[][]>;

export interface MatchOptions {
  /** Injectable embedding function. Pass null to disable the embedding tier. */
  embed: EmbedFn | null;
  /** Cosine-similarity cutoff for the embedding tier. Default 0.75. */
  threshold?: number;
  /**
   * C.Q tier lookup: question text → the user's stored answer. Runs BEFORE
   * the embedding tier (user-entered knowledge beats similarity guessing)
   * but after the rule tier (explicit profile fields always win). A throw
   * is swallowed and treated as no match.
   */
  cqLookup?: (question: string) => string | null;
}

// Alias table: first match wins, so specific rules precede generic ones.
const RULES: Array<{ key: ProfileKey; test: RegExp }> = [
  { key: 'linkedin', test: /linkedin/i },
  { key: 'github', test: /github/i },
  { key: 'first_name', test: /first[\s_-]*name|^given[\s_-]*name$|^fname$/i },
  { key: 'last_name', test: /last[\s_-]*name|^surname$|^family[\s_-]*name$|^lname$/i },
  { key: 'full_name', test: /(^|[^a-z])full[\s_-]*name|^your[\s_-]*name$|^name$/i },
  { key: 'email', test: /\be-?mail\b|\binbox\b/i },
  { key: 'phone', test: /\bphone\b|\bmobile\b|\bcell\b|\btel\b/i },
  { key: 'resume', test: /\bresume\b|\bcv\b|\bcurriculum[\s_-]*vitae\b/i },
  { key: 'website', test: /website|portfolio|\burl\b|personal[\s_-]*(site|url)|\bblog\b/i },
  { key: 'location', test: /location|\bcity\b|\bcountry\b|\bstate\b|\bregion\b/i },
  { key: 'address', test: /address|street|\bzip\b|postal/i },
];

/** All the text a field can be matched on, in resolution priority order. */
export function fieldTexts(field: MatcherField): string[] {
  return [field.label, field.nameAttr, field.ariaLabel, field.placeholder, field.id].filter(
    (t): t is string => typeof t === 'string' && t.length > 0,
  );
}

function ruleMatch(field: MatcherField, allowed: ReadonlyArray<ProfileKey>): ProfileKey | null {
  const texts = fieldTexts(field);
  for (const { key, test } of RULES) {
    if (!allowed.includes(key)) continue;
    if (texts.some((t) => test.test(t))) return key;
  }
  return null;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function matchFields(
  fields: MatcherField[],
  profileKeys: ReadonlyArray<ProfileKey>,
  opts: MatchOptions,
): Promise<MatchResult> {
  const threshold = opts.threshold ?? MATCH_THRESHOLD;
  const mappings: Record<string, FieldMapping> = {};

  // Which labels need the embedding tier?
  const needEmbedding: MatcherField[] = [];
  for (const field of fields) {
    const key = ruleMatch(field, profileKeys);
    if (key) {
      mappings[field.id] = { profileKey: key, confidence: 1, source: 'rule' };
      continue;
    }
    // C.Q tier: the user pre-answered this question. Runs before embeddings
    // so a stored answer always beats similarity guessing; a lookup failure
    // degrades to no match, never throws past the matcher.
    if (opts.cqLookup) {
      try {
        const cqAnswer = opts.cqLookup(fieldTexts(field)[0] ?? field.id);
        if (cqAnswer) {
          mappings[field.id] = { profileKey: null, confidence: 1, source: 'cq', cqAnswer };
          continue;
        }
      } catch {
        // treat as no match — fall through to embeddings
      }
    }
    needEmbedding.push(field);
  }

  if (needEmbedding.length > 0 && opts.embed) {
    // One batched embed call: all unmatched labels + all candidate keys.
    const candidateKeys = profileKeys.slice();
    const texts = [
      ...needEmbedding.map((f) => fieldTexts(f)[0] ?? f.id),
      ...candidateKeys.map((k) => k.replace(/_/g, ' ')),
    ];
    let vectors: number[][] = [];
    try {
      vectors = await opts.embed(texts);
    } catch {
      // Embedding failures degrade to unmatched, never throw past the matcher.
      vectors = [];
    }
    const labelVectors = vectors.slice(0, needEmbedding.length);
    const keyVectors = vectors.slice(needEmbedding.length);
    for (let i = 0; i < needEmbedding.length; i++) {
      const field = needEmbedding[i];
      const lv = labelVectors[i];
      let best: { key: ProfileKey; sim: number } | null = null;
      if (lv) {
        for (let j = 0; j < candidateKeys.length; j++) {
          const kv = keyVectors[j];
          if (!kv) continue;
          const sim = cosineSimilarity(lv, kv);
          if (sim >= threshold && (!best || sim > best.sim)) {
            best = { key: candidateKeys[j], sim };
          }
        }
      }
      mappings[field.id] = best
        ? { profileKey: best.key, confidence: best.sim, source: 'embedding' }
        : { profileKey: null, confidence: 0, source: 'unmatched' };
    }
  } else {
    for (const field of needEmbedding) {
      mappings[field.id] = { profileKey: null, confidence: 0, source: 'unmatched' };
    }
  }

  return { mappings };
}

/**
 * Real bge-m3 call: OpenAI-compatible POST {baseUrl}/embeddings on the
 * freeinference endpoint (same base as llm.ts chat completions).
 */
export async function fetchEmbeddings(
  texts: string[],
  opts: { baseUrl?: string; apiKey?: string; fetchImpl?: typeof fetch } = {},
): Promise<number[][]> {
  // v0.3.1 gateway model: embeddings go through the same engraved gateway
  // (key injected server-side); key only in direct-dev mode.
  const baseUrl = (opts.baseUrl ?? resolveLlmGatewayUrl()).replace(/\/+$/, '');
  const apiKey = opts.apiKey ?? (isDirectDevMode() ? getApiKey() : undefined);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(`${baseUrl}/embeddings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input: texts }),
  });
  if (!res.ok) {
    throw new Error(`bge-m3 embeddings request failed with HTTP ${res.status}`);
  }
  const payload = (await res.json()) as { data?: Array<{ embedding?: unknown; index?: number }> };
  if (!payload?.data || !Array.isArray(payload.data)) {
    throw new Error('bge-m3 embeddings response is malformed: expected { data: [...] }');
  }
  return payload.data.map((d) => {
    if (!Array.isArray(d.embedding)) {
      throw new Error('bge-m3 embeddings response is malformed: entry missing embedding array');
    }
    return d.embedding as number[];
  });
}
