// Issue #156 — learned-answers portability: export/import so human
// corrections survive a reinstall (and can seed other profiles, the fit
// ranker, and the screening-question generator later).
//
// Pure functions over LearnedAnswerStore — no Electron, fully unit-testable.
// The envelope shape and the row whitelist follow the approvals.ts
// known-fields pattern: only the documented keys survive validation, extra
// keys reject the row (no arbitrary key injection).

import type { LearnedAnswerStore } from './learned-answers';
import { normalizeQuestion } from './learned-answers';

/** Export envelope version — bump on breaking shape changes. */
export const LEARNED_EXPORT_VERSION = 1;

/** Sane import cap (issue #156: JSON is small text answers). */
export const LEARNED_IMPORT_MAX_ROWS = 5_000;

/** Single answer/question length cap — anything longer is not a form answer. */
const MAX_FIELD_LENGTH = 10_000;

/** Optional source attribution carried through export. */
export interface LearnedExportRow {
  /** Original question text (as asked). */
  question: string;
  /** normalizeQuestion(question) — the merge key. */
  questionNormalized: string;
  answer: string;
  /** Domain of the job the answer was learned on, when known. */
  sourceDomain?: string;
}

export interface LearnedExportDoc {
  version: number;
  exportedAt: string;
  answers: LearnedExportRow[];
}

export interface ImportResult {
  ok: boolean;
  /** Rows actually added to the store. */
  imported: number;
  /** Rows skipped because a local correction already existed. */
  skippedExisting: number;
  error?: string;
}

function safeDomain(url: string | undefined): string | undefined {
  if (typeof url !== 'string' || url.length === 0) return undefined;
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Dump the store to a portable envelope. `sources` optionally maps question
 * text → job URL the answer was learned on; only the DOMAIN is carried
 * (privacy: no full URLs, no job contents).
 */
export function exportLearnedAnswers(
  store: LearnedAnswerStore,
  sources: Record<string, string> = {}
): LearnedExportDoc {
  const rows = store.list().map((r) => {
    const source = safeDomain(sources[r.question]);
    return {
      question: r.question,
      questionNormalized: r.normalized,
      answer: r.answer,
      ...(source ? { sourceDomain: source } : {})
    };
  });
  return {
    version: LEARNED_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    answers: rows
  };
}

/**
 * Shape gate — validate an import candidate BEFORE touching the store.
 * Whitelist pattern (approvals.ts): every row must have exactly the known
 * string fields; anything else (extra keys, wrong types, empty values,
 * oversized fields, unknown version, row-count cap) rejects the whole file.
 */
export function validateLearnedExport(doc: unknown): {
  ok: boolean;
  error?: string;
  doc?: LearnedExportDoc;
} {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, error: 'not an export document' };
  }
  const d = doc as Record<string, unknown>;
  if (d.version !== LEARNED_EXPORT_VERSION) {
    return { ok: false, error: `unsupported export version (expected ${LEARNED_EXPORT_VERSION})` };
  }
  if (!Array.isArray(d.answers)) {
    return { ok: false, error: 'answers must be an array' };
  }
  if (d.answers.length > LEARNED_IMPORT_MAX_ROWS) {
    return {
      ok: false,
      error: `too many rows (${d.answers.length}); import is capped at ${LEARNED_IMPORT_MAX_ROWS}`
    };
  }
  for (const row of d.answers) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return { ok: false, error: 'answer row must be an object' };
    }
    const r = row as Record<string, unknown>;
    const known = ['question', 'questionNormalized', 'answer', 'sourceDomain', 'exportedAt'];
    for (const key of Object.keys(r)) {
      if (!known.includes(key)) {
        return { ok: false, error: `unknown field "${key}" in answer row` };
      }
    }
    for (const key of ['question', 'answer'] as const) {
      const v = r[key];
      if (typeof v !== 'string' || v.trim() === '') {
        return { ok: false, error: `missing or empty "${key}"` };
      }
      if (v.length > MAX_FIELD_LENGTH) {
        return { ok: false, error: `"${key}" over the ${MAX_FIELD_LENGTH}-character cap` };
      }
    }
    if (r.questionNormalized !== undefined) {
      if (typeof r.questionNormalized !== 'string' || r.questionNormalized.trim() === '') {
        return { ok: false, error: '"questionNormalized" must be a non-empty string when present' };
      }
    }
    if (r.sourceDomain !== undefined && typeof r.sourceDomain !== 'string') {
      return { ok: false, error: '"sourceDomain" must be a string' };
    }
    // The normalized key must actually be the normalization of the question
    // (or absent — the importer recomputes it when missing).
    if (typeof r.questionNormalized === 'string' && r.questionNormalized !== normalizeQuestion(r.question)) {
      return { ok: false, error: 'questionNormalized does not match the question' };
    }
  }
  return { ok: true, doc: doc as unknown as LearnedExportDoc };
}

/**
 * Merge an import document into the store. Existing keys WIN (local
 * corrections are newer than anything exported earlier); imported rows fill
 * gaps only. Idempotent: re-importing the same file adds nothing.
 * Invalid documents are rejected BEFORE any write — the store is untouched.
 */
export function importLearnedAnswers(
  store: LearnedAnswerStore,
  doc: unknown
): ImportResult {
  const check = validateLearnedExport(doc);
  if (!check.ok) {
    return { ok: false, imported: 0, skippedExisting: 0, error: check.error };
  }
  const valid = check.doc!;
  let imported = 0;
  let skippedExisting = 0;
  for (const row of valid.answers) {
    const normalized = row.questionNormalized || normalizeQuestion(row.question);
    if (store.lookup(row.question) !== null) {
      skippedExisting++;
      continue;
    }
    store.save(row.question, row.answer);
    imported++;
    void normalized; // save() derives it identically
  }
  return { ok: true, imported, skippedExisting };
}
