import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LearnedAnswerStore, normalizeQuestion } from '../src/main/learned-answers';
import {
  exportLearnedAnswers,
  importLearnedAnswers,
  validateLearnedExport,
  LEARNED_IMPORT_MAX_ROWS,
  LEARNED_EXPORT_VERSION
} from '../src/main/learned-portability';

/**
 * Issue #156 — learned-answers portability: export → wipe → import →
 * answers identical; malformed/oversized imports rejected cleanly with the
 * store untouched; local corrections win over imported ones; idempotent.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<LearnedAnswerStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-learned-'));
  dirs.push(dir);
  return LearnedAnswerStore.create(join(dir, 'learned.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('validateLearnedExport — shape gate (whitelist pattern)', () => {
  it('accepts a well-formed export envelope', () => {
    const doc = {
      version: LEARNED_EXPORT_VERSION,
      exportedAt: '2026-12-15T00:00:00Z',
      answers: [
        {
          question: 'How many years?',
          questionNormalized: 'how many years',
          answer: '7',
          sourceDomain: 'boards.greenhouse.io'
        }
      ]
    };
    expect(validateLearnedExport(doc).ok).toBe(true);
  });

  it('rejects non-object payloads, wrong version, missing/non-array answers', () => {
    expect(validateLearnedExport(null).ok).toBe(false);
    expect(validateLearnedExport('x').ok).toBe(false);
    expect(validateLearnedExport({ version: 99, answers: [] }).ok).toBe(false);
    expect(validateLearnedExport({ version: LEARNED_EXPORT_VERSION }).ok).toBe(false);
    expect(
      validateLearnedExport({ version: LEARNED_EXPORT_VERSION, answers: 'nope' }).ok
    ).toBe(false);
  });

  it('rejects rows with missing/empty question or answer, or extra unknown keys', () => {
    const bad = [
      { answer: 'a' }, // no question
      { question: 'q' }, // no answer
      { question: '', answer: 'a' },
      { question: 'q', answer: '' },
      { question: 'q', answer: 'a', evil: 'inject' } // arbitrary key injection
    ];
    for (const r of bad) {
      expect(
        validateLearnedExport({ version: LEARNED_EXPORT_VERSION, answers: [r] }).ok
      ).toBe(false);
    }
  });

  it('rejects rows over the sane size cap', () => {
    const huge = { question: 'q', answer: 'x'.repeat(10_001) };
    expect(
      validateLearnedExport({ version: LEARNED_EXPORT_VERSION, answers: [huge] }).ok
    ).toBe(false);
  });

  it('rejects answer arrays over the row-count cap', () => {
    const rows = Array.from({ length: LEARNED_IMPORT_MAX_ROWS + 1 }, (_, i) => ({
      question: `q${i}`,
      answer: 'a'
    }));
    const res = validateLearnedExport({ version: LEARNED_EXPORT_VERSION, answers: rows });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/too many/i);
  });
});

describe('export', () => {
  it('dumps normalized question + answer (+ source domain when present)', async () => {
    const store = await tmpStore();
    store.save('How many years of experience?', '7');
    const doc = exportLearnedAnswers(store, {
      'How many years of experience?': 'https://boards.greenhouse.io/acme/jobs/1'
    });
    expect(doc.version).toBe(LEARNED_EXPORT_VERSION);
    expect(doc.answers).toHaveLength(1);
    expect(doc.answers[0].answer).toBe('7');
    expect(doc.answers[0].questionNormalized).toBe(normalizeQuestion('How many years of experience?'));
    expect(doc.answers[0].sourceDomain).toBe('boards.greenhouse.io');
  });

  it('works on an empty store (valid, zero rows)', async () => {
    const store = await tmpStore();
    const doc = exportLearnedAnswers(store);
    expect(doc.version).toBe(LEARNED_EXPORT_VERSION);
    expect(doc.answers).toEqual([]);
  });
});

describe('import — merge semantics', () => {
  it('export → wipe → import → answers identical (the acceptance test)', async () => {
    const store = await tmpStore();
    store.save('Are you authorized to work in the US?', 'Yes');
    store.save('What is your salary expectation?', '$150k');
    const doc = exportLearnedAnswers(store);

    // Wipe: delete every row.
    for (const row of store.list()) store.delete(row.id);
    expect(store.list()).toHaveLength(0);

    const res = importLearnedAnswers(store, doc);
    expect(res.imported).toBe(2);
    expect(store.lookup('Are you authorized to work in the US?')).toBe('Yes');
    expect(store.lookup('What is your salary expectation?')).toBe('$150k');

    // And round-trips: exporting the imported store matches the original doc.
    const doc2 = exportLearnedAnswers(store);
    expect(doc2.answers.map((a) => [a.questionNormalized, a.answer]).sort()).toEqual(
      doc.answers.map((a) => [a.questionNormalized, a.answer]).sort()
    );
  });

  it('existing local key WINS over the imported answer', async () => {
    const store = await tmpStore();
    store.save('Sponsorship needed?', 'No');
    const doc = {
      version: LEARNED_EXPORT_VERSION,
      exportedAt: '2026-12-15T00:00:00Z',
      answers: [{ question: 'Sponsorship needed?', answer: 'Yes' }]
    };
    const res = importLearnedAnswers(store, doc);
    expect(res.imported).toBe(0);
    expect(res.skippedExisting).toBe(1);
    expect(store.lookup('Sponsorship needed?')).toBe('No');
  });

  it('is idempotent — re-importing adds nothing', async () => {
    const store = await tmpStore();
    store.save('Q1', 'A1');
    const doc = exportLearnedAnswers(store);
    const first = importLearnedAnswers(store, doc);
    const second = importLearnedAnswers(store, doc);
    expect(first.imported).toBe(0); // local already had it
    expect(second.imported).toBe(0);
    expect(store.list()).toHaveLength(1);
  });

  it('rejects malformed JSON payloads cleanly — store untouched', async () => {
    const store = await tmpStore();
    store.save('Keep me', 'yes');
    const before = store.list().map((r) => r.normalized);

    const garbage = 'not json at all {';
    const res1 = importLearnedAnswers(store, garbage as unknown as object);
    expect(res1.ok).toBe(false);
    expect(store.list().map((r) => r.normalized)).toEqual(before);

    const res2 = importLearnedAnswers(store, { version: 999, answers: [] });
    expect(res2.ok).toBe(false);
    expect(store.list().map((r) => r.normalized)).toEqual(before);
  });

  it('rejects oversized files (row cap) — store untouched', async () => {
    const store = await tmpStore();
    store.save('Keep me', 'yes');
    const rows = Array.from({ length: LEARNED_IMPORT_MAX_ROWS + 1 }, (_, i) => ({
      question: `q${i}`,
      answer: 'a'
    }));
    const res = importLearnedAnswers(store, {
      version: LEARNED_EXPORT_VERSION,
      answers: rows
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/too many/i);
    expect(store.list()).toHaveLength(1);
  });

  it('fills gaps: imported rows with NEW normalized keys are added', async () => {
    const store = await tmpStore();
    store.save('Local q', 'local answer');
    const doc = {
      version: LEARNED_EXPORT_VERSION,
      exportedAt: '2026-12-15T00:00:00Z',
      answers: [
        { question: 'Local q', answer: 'imported answer (must lose)' },
        { question: 'New q', answer: 'new answer' }
      ]
    };
    const res = importLearnedAnswers(store, doc);
    expect(res.imported).toBe(1);
    expect(res.skippedExisting).toBe(1);
    expect(store.lookup('Local q')).toBe('local answer');
    expect(store.lookup('New q')).toBe('new answer');
  });
});

describe('file round-trip (the Settings flow serializes to disk)', () => {
  it('JSON.stringify(export) → parse → import restores the store', async () => {
    const store = await tmpStore();
    store.save('Notice period?', '2 weeks');
    const doc = exportLearnedAnswers(store);
    const file = join(dirs[0], 'learned-export.json');
    writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8');

    const store2 = await tmpStore();
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const res = importLearnedAnswers(store2, parsed);
    expect(res.ok).toBe(true);
    expect(store2.lookup('Notice period?')).toBe('2 weeks');
  });
});
