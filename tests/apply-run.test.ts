import { describe, it, expect } from 'vitest';
import { deriveRunView } from '../src/main/apply-run';
import type { ApplicationRow } from '../src/main/apply-queue';

/**
 * Issue #102: run-level progress state for the apply modal. Pure derivation
 * from an ApplicationRow[] snapshot — no Electron, no db.
 */

function row(over: Partial<ApplicationRow>): ApplicationRow {
  return {
    id: 1,
    job_id: 'j1',
    title: 'Engineer',
    company: 'Acme',
    url: 'https://x/1',
    source: 'greenhouse',
    state: 'queued',
    error: '',
    excluded: 0,
    interview_preview: '',
    created_at: '',
    updated_at: '',
    ...over
  };
}

describe('deriveRunView', () => {
  it('is idle with no rows', () => {
    const v = deriveRunView([]);
    expect(v.phase).toBe('idle');
    expect(v.current).toBeNull();
  });

  it('is idle when everything is still queued (run not started)', () => {
    const v = deriveRunView([row({}), row({ id: 2, job_id: 'j2' })]);
    expect(v.phase).toBe('idle');
    expect(v.current).toBeNull();
  });

  it('is running while a row is filling, with current item, stage and position', () => {
    const v = deriveRunView([
      row({ state: 'submitted' }),
      row({ id: 2, job_id: 'j2', company: 'Mochi Health', state: 'filling' }),
      row({ id: 3, job_id: 'j3', company: 'SAIC', state: 'queued' })
    ]);
    expect(v.phase).toBe('running');
    expect(v.current?.company).toBe('Mochi Health');
    expect(v.current?.stage).toBe('filling');
    expect(v.current?.position).toBe(2);
    expect(v.current?.total).toBe(3);
  });

  it('maps awaiting-review to the review stage and stays running', () => {
    const v = deriveRunView([
      row({ id: 2, job_id: 'j2', company: 'SAIC', state: 'awaiting-review' })
    ]);
    expect(v.phase).toBe('running');
    expect(v.current?.stage).toBe('review');
    expect(v.current?.company).toBe('SAIC');
  });

  it('maps queued current-candidate rows to the opening stage when a run is active', () => {
    const v = deriveRunView([
      row({ state: 'filling' }),
      row({ id: 2, job_id: 'j2', state: 'queued' })
    ]);
    // current is the filling row; the queued one is a later item
    expect(v.current?.stage).toBe('filling');
    expect(v.items[1].state).toBe('queued');
  });

  it('excludes cancelled and excluded rows from the queue count', () => {
    const v = deriveRunView([
      row({ state: 'filling' }),
      row({ id: 2, job_id: 'j2', state: 'cancelled' }),
      row({ id: 3, job_id: 'j3', excluded: 1 })
    ]);
    expect(v.current?.total).toBe(1);
    expect(v.items.some((i) => i.state === 'cancelled')).toBe(false);
    expect(v.items.some((i) => i.jobId === 'j3')).toBe(false);
  });

  it('is complete when the run finished with successes', () => {
    const v = deriveRunView([
      row({ state: 'submitted' }),
      row({ id: 2, job_id: 'j2', state: 'submitted' })
    ]);
    expect(v.phase).toBe('complete');
    expect(v.current).toBeNull();
    expect(v.summary).toEqual({ total: 2, submitted: 2, failed: 0, cancelled: 0 });
  });

  it('is complete with a partial end state surfaced per item', () => {
    const v = deriveRunView([
      row({ state: 'submitted' }),
      row({ id: 2, job_id: 'j2', state: 'failed', error: 'timeout' })
    ]);
    expect(v.phase).toBe('complete');
    expect(v.summary).toEqual({ total: 2, submitted: 1, failed: 1, cancelled: 0 });
    expect(v.items.find((i) => i.jobId === 'j2')?.error).toBe('timeout');
  });

  it('is complete when the whole run was cancelled', () => {
    const v = deriveRunView([
      row({ state: 'cancelled' }),
      row({ id: 2, job_id: 'j2', state: 'cancelled' })
    ]);
    expect(v.phase).toBe('complete');
    expect(v.summary?.cancelled).toBe(2);
  });

  it('is running when work remains queued after a failure (chain continues)', () => {
    const v = deriveRunView([
      row({ state: 'failed' }),
      row({ id: 2, job_id: 'j2', state: 'queued' })
    ]);
    expect(v.phase).toBe('running');
    expect(v.current?.jobId).toBe('j2');
    expect(v.current?.stage).toBe('opening');
  });

  // Explicit-count plan scope (issue #239 follow-up): the modal's "N of M"
  // must count the planned rows, not the whole queue — a 3-job plan in a
  // 304-row queue showed "1 of 304".
  it('scopes items/total/summary to the planned rows when a plan scope is given', () => {
    const rows = [
      row({ state: 'filling' }),
      row({ id: 2, job_id: 'j2', state: 'queued' }),
      row({ id: 3, job_id: 'j3', state: 'queued' }),
      row({ id: 4, job_id: 'j4', state: 'queued' })
    ];
    const v = deriveRunView(rows, undefined, new Set(['j1', 'j2', 'j3']));
    expect(v.current?.total).toBe(3);
    expect(v.items.map((i) => i.jobId)).toEqual(['j1', 'j2', 'j3']);
  });

  it('completes when the scoped rows are terminal even if unscoped rows stay queued', () => {
    const rows = [
      row({ state: 'failed' }),
      row({ id: 2, job_id: 'j2', state: 'cancelled' }),
      row({ id: 3, job_id: 'j3', state: 'queued' }),
      row({ id: 4, job_id: 'j4', state: 'queued' })
    ];
    const v = deriveRunView(rows, undefined, new Set(['j1', 'j2']));
    expect(v.phase).toBe('complete');
    expect(v.summary).toEqual({ total: 2, submitted: 0, failed: 1, cancelled: 1 });
  });

  // Issue #295: a timed-out OPENING leg (row failed, nothing queued left in
  // the plan) must terminate the modal — never a fake "running/opening" over
  // a dead run.
  it('is complete when the only row failed at OPENING (no queued work left)', () => {
    const v = deriveRunView([
      row({ state: 'failed', error: 'This application page took too long to load — try again or skip it.' })
    ]);
    expect(v.phase).toBe('complete');
    expect(v.current).toBeNull();
    expect(v.summary).toEqual({ total: 1, submitted: 0, failed: 1, cancelled: 0 });
  });

  it('ignores an empty scope set (treated as no scope, not zero rows)', () => {
    const rows = [
      row({ state: 'failed' }),
      row({ id: 2, job_id: 'j2', state: 'queued' })
    ];
    const v = deriveRunView(rows, undefined, new Set<string>());
    expect(v.phase).toBe('running');
    expect(v.current?.total).toBe(2);
  });
});
