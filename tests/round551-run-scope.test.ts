import { describe, it, expect } from 'vitest';
import { selectRunQueue } from '../src/main/apply-run';
import type { ApplicationRow } from '../src/main/apply-queue';

/**
 * Issue #551 slice 3 — the queue-sweep defect (r45/r47 hazard).
 *
 * r47: "apply to the best ones" planned ONE row; the run processed OTHER
 * queued rows until Stop run. r45: the same sweep family. The door:
 * selectRunQueue's stale-scope fallback — it only sees QUEUED rows, so a
 * plan whose row is currently ACTIVE (awaiting-review / filling, e.g. the
 * review pause) reads as "scope matches nothing" and reopens the WHOLE
 * queue for any second Proceed / apply-intent fired mid-run.
 *
 * Contract: a run touches ONLY its planned rows. The whole-queue fallback
 * is reserved for a genuinely DEAD scope — its rows no longer exist in the
 * store at all (#312's silent no-op, preserved). A live plan (its rows
 * exist but are not queued) never widens: the selection is empty and the
 * scope stays installed.
 */

const row = (job_id: string, extra: Record<string, unknown> = {}): ApplicationRow =>
  ({
    job_id,
    title: `T-${job_id}`,
    company: 'C',
    url: `https://example.com/${job_id}`,
    source: 'test',
    state: 'queued',
    error: '',
    excluded: false,
    ...extra
  } as unknown as ApplicationRow);

const queuedRow = (job_id: string) => row(job_id, { state: 'queued' });
const reviewRow = (job_id: string) => row(job_id, { state: 'awaiting-review' });
const fillingRow = (job_id: string) => row(job_id, { state: 'filling' });
const failedRow = (job_id: string) => row(job_id, { state: 'failed' });

describe('#551 run scoping: a run touches exactly its planned rows', () => {
  it('a plan whose row is AWAITING-REVIEW never reopens the whole queue', () => {
    const allQueued = [queuedRow('other-1'), queuedRow('other-2')];
    const allRows = [reviewRow('planned-1'), ...allQueued];
    const sel = selectRunQueue(allQueued, new Set(['planned-1']), allRows);
    expect(sel.queue).toEqual([]);
    expect(sel.scopeReopened).toBe(false);
  });

  it('a plan whose row is FILLING never reopens the whole queue', () => {
    const allQueued = [queuedRow('other-1')];
    const allRows = [fillingRow('planned-1'), ...allQueued];
    const sel = selectRunQueue(allQueued, new Set(['planned-1']), allRows);
    expect(sel.queue).toEqual([]);
    expect(sel.scopeReopened).toBe(false);
  });

  it('a plan whose rows are QUEUED still selects exactly the planned rows', () => {
    const allQueued = [queuedRow('planned-1'), queuedRow('other-1')];
    const allRows = [...allQueued];
    const sel = selectRunQueue(allQueued, new Set(['planned-1']), allRows);
    expect(sel.queue.map((r) => r.job_id)).toEqual(['planned-1']);
    expect(sel.scopeReopened).toBe(false);
  });

  it('a genuinely DEAD scope (rows gone from the store) keeps the #312 whole-queue fallback', () => {
    const allQueued = [queuedRow('other-1'), queuedRow('other-2')];
    const allRows = [...allQueued]; // planned rows deleted
    const sel = selectRunQueue(allQueued, new Set(['deleted-1']), allRows);
    expect(sel.queue.map((r) => r.job_id)).toEqual(['other-1', 'other-2']);
    expect(sel.scopeReopened).toBe(true);
  });

  it('a scope row that exists but is TERMINAL never widens the run either', () => {
    const allQueued = [queuedRow('other-1')];
    const allRows = [failedRow('planned-1'), ...allQueued];
    const sel = selectRunQueue(allQueued, new Set(['planned-1']), allRows);
    expect(sel.queue).toEqual([]);
    expect(sel.scopeReopened).toBe(false);
  });

  it('no scope (null) still runs the whole queue', () => {
    const allQueued = [queuedRow('a'), queuedRow('b')];
    const sel = selectRunQueue(allQueued, null, allQueued);
    expect(sel.queue).toHaveLength(2);
    expect(sel.scopeReopened).toBe(false);
  });

  it('excluded rows are never selected even inside the scope (#361 kept)', () => {
    const planned = row('planned-1', { state: 'queued', excluded: true });
    const allQueued = [queuedRow('other-1')];
    const allRows = [planned, ...allQueued];
    const sel = selectRunQueue(allQueued, new Set(['planned-1']), allRows);
    expect(sel.queue).toEqual([]);
    expect(sel.scopeReopened).toBe(false);
  });
});
