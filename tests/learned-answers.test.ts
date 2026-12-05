import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LearnedAnswerStore,
  normalizeQuestion
} from '../src/main/learned-answers';

/**
 * Learning loop v1 (issue #17 scope item 4): normalize + exact/normalized
 * reuse of user answers.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<LearnedAnswerStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-learned-test-'));
  dirs.push(dir);
  return LearnedAnswerStore.create(join(dir, 'learned.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('normalizeQuestion', () => {
  it('lowercases and collapses whitespace/punctuation', () => {
    expect(normalizeQuestion('How many years of  Node.js  experience?')).toBe(
      'how many years of nodejs experience'
    );
  });

  it('is stable across punctuation variants', () => {
    expect(normalizeQuestion('Are you authorized to work in the U.S.?')).toBe(
      normalizeQuestion('are you authorized to work in the US')
    );
  });
});

describe('LearnedAnswerStore', () => {
  it('saves and looks up by normalized question', async () => {
    const store = await tmpStore();
    store.save('How many years of Node.js experience do you have?', '6');
    expect(store.lookup('how many years of node.js experience do you have?')).toBe('6');
    expect(store.lookup('HOW MANY YEARS OF NODEJS EXPERIENCE DO YOU HAVE')).toBe('6');
    store.close();
  });

  it('returns null for unknown questions', async () => {
    const store = await tmpStore();
    expect(store.lookup('What is your favorite pizza topping?')).toBeNull();
    store.close();
  });

  it('re-answering the same normalized question updates the answer', async () => {
    const store = await tmpStore();
    store.save('Are you authorized to work in the U.S.?', 'Yes');
    store.save('are you authorized to work in the US', 'Yes, no sponsorship needed');
    const rows = store.list();
    expect(rows).toHaveLength(1);
    expect(rows[0].answer).toBe('Yes, no sponsorship needed');
    store.close();
  });

  // Issue #33 features-7: fuzzy lookup
  describe('lookupBest', () => {
    it('matches a token-overlap variant above the threshold', async () => {
      const store = await tmpStore();
      store.save('Are you legally authorized to work in the United States?', 'Yes');
      expect(store.lookupBest('Are you legally authorized to work in the US?')).toBe('Yes');
      store.close();
    });

    it('falls back to exact lookup first', async () => {
      const store = await tmpStore();
      store.save('Are you authorized to work in the US?', 'Yes');
      expect(store.lookupBest('Are you authorized to work in the U.S.?')).toBe('Yes');
      store.close();
    });

    it('returns null when best score is below the threshold', async () => {
      const store = await tmpStore();
      store.save('Are you legally authorized to work in the United States?', 'Yes');
      expect(store.lookupBest('What is your favorite pizza topping?')).toBeNull();
      store.close();
    });

    it('returns null for an empty store', async () => {
      const store = await tmpStore();
      expect(store.lookupBest('Why do you want to work here?')).toBeNull();
      store.close();
    });
  });

  // Issue #33 features-10: delete
  it('delete removes the row', async () => {
    const store = await tmpStore();
    const row = store.save('Why do you want to work here?', 'Your stack matches mine.');
    expect(store.list()).toHaveLength(1);
    store.delete(row.id);
    expect(store.list()).toHaveLength(0);
    expect(store.lookup('Why do you want to work here?')).toBeNull();
    store.close();
  });

  it('persists across reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-learned-test-'));
    dirs.push(dir);
    const dbPath = join(dir, 'learned.db');
    const s1 = await LearnedAnswerStore.create(dbPath);
    s1.save('Why do you want to work here?', 'Your stack matches mine.');
    s1.close();
    const s2 = await LearnedAnswerStore.create(dbPath);
    expect(s2.lookup('Why do you want to work here?')).toBe('Your stack matches mine.');
    s2.close();
  });
});
