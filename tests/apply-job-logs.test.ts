import { describe, it, expect } from 'vitest';
import { ApplyJobLogBuffer, MAX_JOB_LOG_ENTRIES } from '../src/main/apply-job-logs';

/** Actify replication feature 5: per-job log ring buffer (main process). */

describe('ApplyJobLogBuffer', () => {
  it('stores entries per jobId with timestamps', () => {
    const buf = new ApplyJobLogBuffer(() => 1000);
    buf.append('j1', 'navigate', 'Opening the application page');
    expect(buf.tail('j1')).toEqual([
      { ts: 1000, kind: 'navigate', message: 'Opening the application page' }
    ]);
  });

  it('returns entries oldest-first', () => {
    const t = { n: 0 };
    const buf = new ApplyJobLogBuffer(() => ++t.n * 10);
    buf.append('j1', 'a', 'first');
    buf.append('j1', 'b', 'second');
    buf.append('j1', 'c', 'third');
    expect(buf.tail('j1').map((e) => e.message)).toEqual(['first', 'second', 'third']);
  });

  it('evicts the oldest entry beyond the 200-entry cap', () => {
    const buf = new ApplyJobLogBuffer(() => 1);
    for (let i = 0; i < MAX_JOB_LOG_ENTRIES + 20; i++) {
      buf.append('j1', 'tool_call', `entry ${i}`);
    }
    const log = buf.tail('j1');
    expect(log).toHaveLength(MAX_JOB_LOG_ENTRIES);
    expect(log[0].message).toBe(`entry ${20}`);
    expect(log[log.length - 1].message).toBe(`entry ${MAX_JOB_LOG_ENTRIES + 19}`);
  });

  it('keeps jobs isolated and returns empty for unknown jobs', () => {
    const buf = new ApplyJobLogBuffer(() => 1);
    buf.append('j1', 'navigate', 'one');
    buf.append('j2', 'navigate', 'two');
    expect(buf.tail('j1').map((e) => e.message)).toEqual(['one']);
    expect(buf.tail('j2').map((e) => e.message)).toEqual(['two']);
    expect(buf.tail('nope')).toEqual([]);
  });

  it('drops empty messages and coerces kind/message to strings', () => {
    const buf = new ApplyJobLogBuffer(() => 1);
    buf.append('j1', 'k', '');
    buf.append('j1', 42 as unknown as string, 7 as unknown as string);
    expect(buf.tail('j1')).toEqual([{ ts: 1, kind: '42', message: '7' }]);
  });
});
