import { describe, it, expect } from 'vitest';
import { selectRunQueue } from '../src/main/apply-run';
import type { ApplicationRow } from '../src/main/apply-queue';

/**
 * Issue #312 repro: an apply run hangs forever at OPENING with no browser
 * launch, no log entries, and no row state change. Root cause: a STALE
 * non-empty plan scope (plannedJobIds — a plan stopped mid-run never drains
 * it, because processNextQueued returns early on runStopped before the drain
 * check) filtered the re-included job out of startApplyRun's queue. The run
 * started nothing, silently: next === undefined, ok:true, started:false.
 * The row stayed 'queued' — which the run overlay renders as OPENING —
 * forever. "Start applying" (an explicit user run) must never be a silent
 * no-op while queued rows exist.
 */

function row(jobId: string): ApplicationRow {
  return {
    id: 0,
    job_id: jobId,
    title: 'Senior UI/UX',
    company: 'Arcsen',
    url: 'https://apply.workable.com/j/x',
    source: 'workable',
    state: 'queued',
    error: '',
    excluded: 0,
    fitScore: null,
    interview_preview: '',
    run_id: '',
    epoch: 0,
    lease_heartbeat: 0,
    attempts: 0,
    created_at: '',
    updated_at: ''
  };
}

describe('issue #312 — startApplyRun queue selection vs stale plan scope', () => {
  it('a stale scope matching no queued row falls back to the whole queue', () => {
    const allQueued = [row('arcsen-1')];
    const scope = new Set(['old-plan-job-a', 'old-plan-job-b']);
    const sel = selectRunQueue(allQueued, scope);
    expect(sel.queue.map((r) => r.job_id)).toEqual(['arcsen-1']);
    expect(sel.scopeReopened).toBe(true);
  });

  it('a live scope still scopes the run to the planned rows', () => {
    const allQueued = [row('p1'), row('other')];
    const sel = selectRunQueue(allQueued, new Set(['p1']));
    expect(sel.queue.map((r) => r.job_id)).toEqual(['p1']);
    expect(sel.scopeReopened).toBe(false);
  });

  it('null scope (no plan) runs the whole queue', () => {
    const allQueued = [row('a'), row('b')];
    const sel = selectRunQueue(allQueued, null);
    expect(sel.queue).toHaveLength(2);
    expect(sel.scopeReopened).toBe(false);
  });

  it('an empty drained scope reopens the whole queue', () => {
    const allQueued = [row('a')];
    const sel = selectRunQueue(allQueued, new Set<string>());
    expect(sel.queue).toHaveLength(1);
    expect(sel.scopeReopened).toBe(true);
  });

  it('stale scope with an empty queue stays empty (nothing to run)', () => {
    const sel = selectRunQueue([], new Set(['gone']));
    expect(sel.queue).toHaveLength(0);
    expect(sel.scopeReopened).toBe(true);
  });
});
