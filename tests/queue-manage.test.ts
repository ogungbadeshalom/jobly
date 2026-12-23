import { describe, it, expect } from 'vitest';
import { QueueManager, type QueueManagerDeps, type QueueRowLike } from '../src/main/queue-manage';

/**
 * Issue #265: the queue manager behind the new queue-management intents.
 * Contract (UX-brief §1.3 queue-manage + #189 two-step destructive pattern):
 * - "stop the run" stops (never starts) — the panel's own stop mechanics.
 * - "wipe the queues" ARMS and asks; only an explicit confirm executes.
 * - "remove the failed jobs" removes dead rows only.
 * - "re-include the excluded jobs" un-excludes.
 * - Nothing here ever fetches jobs or starts a run.
 */

function makeDeps(rows: QueueRowLike[]): QueueManagerDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    rows: () => rows,
    stopAll: () => {
      calls.push('stopAll');
      // #283 D5: the real stopAllApplyRows reports cancelled (live rows) and
      // skipped (queued rows now excluded) separately.
      return {
        ok: true,
        cancelled: rows.filter((r) => r.state === 'filling' || r.state === 'awaiting-review').length,
        skipped: rows.filter((r) => r.state === 'queued' && !r.excluded).length
      };
    },
    removeRow: (jobId) => {
      calls.push(`remove:${jobId}`);
      return { ok: true };
    },
    setExcluded: (jobId, excluded) => {
      calls.push(`exclude:${jobId}:${excluded}`);
      return { ok: true };
    }
  };
}

const row = (id: string, state: string, excluded = 0): QueueRowLike => ({
  job_id: id,
  title: `T-${id}`,
  company: 'Acme',
  state,
  excluded
});

describe('QueueManager — issue #265', () => {
  it('stop() calls stopAll and reports the counts', () => {
    const deps = makeDeps([row('j1', 'filling'), row('j2', 'queued')]);
    const m = new QueueManager(deps);
    const r = m.stop();
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/Stopped\. 1 cancelled, 1 skipped/);
    expect(deps.calls).toEqual(['stopAll']);
  });

  it('stop() narration states actual counts — never "cancelled or skipped" (#283 D5)', () => {
    // The QA repro: 36-row run stopped → 1 cancelled, 35 queued (skipped).
    // The narration must report both real numbers, not a merged total.
    const deps = makeDeps([row('j1', 'filling'), ...Array.from({ length: 35 }, (_, i) => row(`q${i}`, 'queued'))]);
    const m = new QueueManager(deps);
    const r = m.stop();
    expect(r.ok).toBe(true);
    expect(r.message).toContain('1 cancelled');
    expect(r.message).toContain('35 skipped');
    expect(r.message).not.toMatch(/cancelled or skipped/i);
    // act-or-ask: still reports the action taken.
    expect(r.message).toMatch(/Stopped\./);
  });

  it('stop() with only queued rows reports skips, not a merged count (#283 D5)', () => {
    const deps = makeDeps([row('q1', 'queued'), row('q2', 'queued')]);
    const m = new QueueManager(deps);
    const r = m.stop();
    expect(r.ok).toBe(true);
    expect(r.message).toContain('2 skipped');
    expect(r.message).not.toMatch(/cancelled or skipped/i);
  });

  it('stop() with an idle queue says so (act-or-ask)', () => {
    const deps = makeDeps([row('j1', 'submitted')]);
    const m = new QueueManager(deps);
    const r = m.stop();
    expect(r.message).toMatch(/Nothing was running/i);
  });

  // Issue #402: with NO run live, "stop"/"pause the run" must NOT report the
  // last run's stop partition ("Stopped. 3 skipped.") — the partition is only
  // valid for a run this action actually stopped. The narration says plainly
  // there is no active run, and the stop mechanics never fire.
  describe('issue #402 — no active run', () => {
    it('stop() with no run live says "No active run" and never emits a partition', () => {
      const deps = makeDeps([row('q1', 'queued'), row('q2', 'queued'), row('q3', 'queued')]);
      deps.runLive = () => false;
      const m = new QueueManager(deps);
      const r = m.stop();
      expect(r.ok).toBe(true);
      expect(r.message).toMatch(/no active run/i);
      expect(r.message).not.toMatch(/Stopped\./);
      expect(r.message).not.toMatch(/skipped/i);
      expect(deps.calls).toEqual([]); // stopAll never fires — nothing to stop
    });

    it('stop() with no run live and an idle queue says the same, no history narration', () => {
      const deps = makeDeps([row('s1', 'submitted')]);
      deps.runLive = () => false;
      const m = new QueueManager(deps);
      const r = m.stop();
      expect(r.message).toMatch(/no active run/i);
      expect(r.message).not.toMatch(/Stopped\./);
    });

    it('regression: stop() with a run live still reports the exact partition', () => {
      const deps = makeDeps([
        row('f1', 'filling'),
        row('x1', 'failed'),
        row('c1', 'filling'),
        row('q1', 'queued'),
        row('e1', 'queued', 1),
        row('s1', 'submitted')
      ]);
      deps.runLive = () => true;
      const m = new QueueManager(deps);
      const r = m.stop();
      expect(r.ok).toBe(true);
      expect(r.message).toMatch(/Stopped\. 2 cancelled, 1 skipped, 1 already excluded, 1 failed, 1 submitted/);
      // filled + failed + cancelled + skipped + excluded = total (6)
      expect(deps.calls).toEqual(['stopAll']);
    });
  });

  it('armWipe() arms and asks; confirmWipe() then excludes queued + removes dead rows', () => {
    const deps = makeDeps([
      row('q1', 'queued'),
      row('q2', 'queued', 1), // already excluded — no-op
      row('f1', 'failed'),
      row('c1', 'cancelled'),
      row('s1', 'submitted') // history — untouched
    ]);
    const m = new QueueManager(deps);
    const armed = m.armWipe();
    expect(armed.armed).toBe(true);
    expect(armed.message).toMatch(/1 queued job/);
    expect(armed.message).toMatch(/confirm/i);
    expect(deps.calls).toEqual([]); // nothing destructive yet

    const done = m.confirmWipe();
    expect(done.ok).toBe(true);
    expect(done.message).toMatch(/1 queued job excluded, 2 failed\/cancelled rows removed/i);
    expect(deps.calls).toContain('exclude:q1:true');
    expect(deps.calls).toContain('remove:f1');
    expect(deps.calls).toContain('remove:c1');
    expect(deps.calls).not.toContain('remove:s1');
    expect(m.isArmed()).toBe(false);
  });

  it('confirmWipe() without an armed action refuses (never wipes on a stray "confirm")', () => {
    const deps = makeDeps([row('q1', 'queued')]);
    const m = new QueueManager(deps);
    const r = m.confirmWipe();
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/Nothing is waiting/i);
    expect(deps.calls).toEqual([]);
  });

  it('armWipe() with nothing to clear does not arm', () => {
    const deps = makeDeps([]);
    const m = new QueueManager(deps);
    const r = m.armWipe();
    expect(r.armed).toBeUndefined();
    expect(r.message).toMatch(/already empty/i);
    expect(m.isArmed()).toBe(false);
  });

  it('removeFailed() removes only failed/cancelled rows', () => {
    const deps = makeDeps([row('f1', 'failed'), row('q1', 'queued'), row('s1', 'submitted')]);
    const m = new QueueManager(deps);
    const r = m.removeFailed();
    expect(r.message).toMatch(/Removed 1 failed\/cancelled row/);
    expect(deps.calls).toEqual(['remove:f1']);
  });

  it('includeAll() re-includes only excluded queued rows', () => {
    const deps = makeDeps([row('q1', 'queued', 1), row('q2', 'queued', 0), row('s1', 'submitted', 1)]);
    const m = new QueueManager(deps);
    const r = m.includeAll();
    expect(r.message).toMatch(/Re-included 1 job/);
    expect(deps.calls).toEqual(['exclude:q1:false']);
  });
});
