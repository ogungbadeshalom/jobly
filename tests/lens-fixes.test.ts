import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';

/**
 * Lens findings round: 5 fixes.
 * a. enqueue must not resurrect terminal (submitted/cancelled) rows
 * b. lookupBest (fuzzy) wired where exact lookup was used
 * c. onStateChange carries the row (argless calls bound undefined)
 * d. cancel errors surface in the review panel; dialog stays open
 * e. applyStatusFor narrates failed/cancelled (was null)
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-lens-test-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

describe('lens fix a: enqueue does not resurrect terminal rows', () => {
  it('keeps a submitted row submitted on re-approval', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.setState(JOB.id, 'filling');
    store.setState(JOB.id, 'awaiting-review');
    store.setState(JOB.id, 'submitted');
    store.enqueue(JOB);
    expect(store.getByJobId(JOB.id)?.state).toBe('submitted');
    store.close();
  });

  it('keeps a cancelled row cancelled on re-approval', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.setState(JOB.id, 'filling');
    store.setState(JOB.id, 'awaiting-review');
    store.setState(JOB.id, 'cancelled');
    store.enqueue(JOB);
    expect(store.getByJobId(JOB.id)?.state).toBe('cancelled');
    store.close();
  });

  it('still requeues a failed row (retry path stays legal)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.setState(JOB.id, 'failed', 'boom');
    store.enqueue(JOB);
    expect(store.getByJobId(JOB.id)?.state).toBe('queued');
    expect(store.getByJobId(JOB.id)?.error).toBe('');
    store.close();
  });

  it('still refreshes metadata of a queued row', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.enqueue({ ...JOB, title: 'Staff Engineer' });
    const row = store.getByJobId(JOB.id);
    expect(row?.state).toBe('queued');
    expect(row?.title).toBe('Staff Engineer');
    store.close();
  });
});

describe('lens fix b: lookupBest fuzzy lookup', () => {
  it('recovers a learned answer via token overlap when exact match misses', async () => {
    const { LearnedAnswerStore } = await import('../src/main/learned-answers');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-lens-test-'));
    dirs.push(dir);
    const store = await LearnedAnswerStore.create(join(dir, 'learned.db'));
    store.save('How many years of Node.js experience do you have?', '6');
    // The agent's phrasing differs from the saved question — exact lookup misses.
    expect(store.lookup('years of nodejs experience')).toBeNull();
    // Fuzzy lookup finds it (token overlap above SIMILARITY_THRESHOLD).
    expect(store.lookupBest('How many years of nodejs experience?')).toBe('6');
    store.close();
  });

  it('returns null when nothing is similar', async () => {
    const { LearnedAnswerStore } = await import('../src/main/learned-answers');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-lens-test-'));
    dirs.push(dir);
    const store = await LearnedAnswerStore.create(join(dir, 'learned.db'));
    store.save('Are you authorized to work in the U.S.?', 'Yes');
    expect(store.lookupBest('What is your favorite pizza topping?')).toBeNull();
    store.close();
  });

  it('main wires learnedLookup to lookupBest, not lookup', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync('src/main/index.ts', 'utf8')
    );
    expect(src).toContain('lookupBest');
    expect(src).not.toMatch(/learned!\.lookup\(/);
  });
});

describe('lens fix c: onStateChange passes the row', () => {
  it('every agent onStateChange call site passes the row', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync('src/main/apply-agent.ts', 'utf8')
    );
    expect(src).toContain('row?: ApplicationRow');
    expect(src).toMatch(/onStateChange\(jobId[^)]*applyStore\.getByJobId\(jobId\)\)/);
  });
});

describe('lens fix c (extra): onStateChange deps type accepts the optional row', () => {
  it('agent deps type declares the optional row parameter', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync('src/main/apply-agent.ts', 'utf8')
    );
    expect(src).toContain(
      'onStateChange: (jobId: string, state: string, row?: ApplicationRow) => void;'
    );
  });
});

describe('lens fix e: failed/cancelled rows carry a visible error', () => {
  it('the failed row records the error for the run progress modal (issue #102 — narration left chat)', () => {
    // Superseded by issue #102: apply narration moved from chat lines to the
    // run progress modal, which renders row.error per item. The store-level
    // contract this test checked (failed rows carry the error text) still holds.
    return import('../src/main/apply-run').then(({ deriveRunView }) => {
      const rows: import('../src/main/apply-queue').ApplicationRow[] = [
        { id: 1, job_id: 'j1', title: 'Eng', company: 'Acme', url: 'https://x/1', source: 'greenhouse', state: 'failed', error: 'page crashed', excluded: 0, interview_preview: '', created_at: '', updated_at: '' }
      ];
      const v = deriveRunView(rows);
      expect(v.items[0].error).toBe('page crashed');
    });
  });
});
