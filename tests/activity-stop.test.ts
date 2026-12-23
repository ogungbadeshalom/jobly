// Issue #367: when a run stops, chat activity rows that are still "running"
// (e.g. a stale "Searching job feeds" row) must be removed — and must NOT
// come back from late events of the same execution. Terminal rows (history)
// stay. Pure helper so the rule is testable without Electron.
import { describe, it, expect } from 'vitest';
import { dropRunningActivity, runningExecutionIds } from '../src/renderer/activity-stop';

type Ev = { executionId: string; operation: string; status: string; timestamp: number };

const ev = (over: Partial<Ev>): Ev => ({
  executionId: 'search-1-1000',
  operation: 'searchJobFeeds',
  status: 'running',
  timestamp: 1,
  ...over
});

describe('#367 stop finalizes chat activity rows', () => {
  it('dropRunningActivity removes running rows and keeps terminal history', () => {
    const events: Ev[] = [
      ev({ status: 'running' }),
      ev({ operation: 'scoreJobs', status: 'completed' }),
      ev({ executionId: 'apply-1-2', operation: 'processJob', status: 'failed' })
    ];
    const out = dropRunningActivity(events);
    expect(out).toHaveLength(2);
    expect(out.some((e) => e.status === 'running')).toBe(false);
    expect(out.map((e) => e.operation).sort()).toEqual(['processJob', 'scoreJobs']);
  });

  it('runningExecutionIds lists every execution that still has a running row', () => {
    const events: Ev[] = [
      ev({ executionId: 'search-1-1000', status: 'running' }),
      ev({ executionId: 'search-1-1000', operation: 'scoreJobs', status: 'completed' }),
      ev({ executionId: 'search-2-2000', status: 'running' })
    ];
    expect([...runningExecutionIds(events)].sort()).toEqual(['search-1-1000', 'search-2-2000']);
  });

  it('an empty activity list is a no-op', () => {
    expect(dropRunningActivity([])).toEqual([]);
    expect([...runningExecutionIds([])]).toEqual([]);
  });
});
