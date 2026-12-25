import { describe, it, expect, afterEach, vi } from 'vitest';
// vi still used for afterEach restore in the breaker suites.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForFormReady, userFacingFormFailure } from '../src/main/form-readiness';
import { FailureBreaker } from '../src/main/apply-run';
import { ApplyStore } from '../src/main/apply-queue';

/**
 * Issue #248: Workday wait-and-recheck + identical-failure circuit breaker.
 *
 * Part 1 (form-readiness): on the first not-ready verdict the agent rechecks
 * at +5s and +12s before declaring "didn't load a form" — all of it INSIDE
 * the 60s OPENING deadline (issue #295) — emitting "waiting for the form to
 * render…" activity so the run modal shows progress.
 *
 * Part 2 (apply-run/apply-queue): 3 CONSECUTIVE identical failure reasons per
 * run pause the run — remaining queued rows go to the persisted 'paused'
 * state with the run-level message; Continue resumes the queue, Stop marks
 * the remaining rows stopped. 3 DIFFERENT reasons never trip it.
 */

const FORM_FAIL = "This application page didn't load a form — try again or skip.";
const BREAKER_MESSAGE = '3 attempts failed with the same reason — continue?';

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-248-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}

function enqueueTwo(store: ApplyStore): void {
  store.enqueue({ id: 'j1', title: 'A', company: 'Acme', url: 'https://x/1', source: 's' });
  store.enqueue({ id: 'j2', title: 'B', company: 'Beta', url: 'https://x/2', source: 's' });
}

describe('issue #248 — wait-and-recheck (form-readiness)', () => {
  /** Drive waitForFormReady with an injected clock + instant sleep, so the
   * +5s/+12s recheck timing is tested deterministically (no fake timers). */
  function waitWithClock(opts: {
    probe: () => { form: boolean; fields: number } | null;
    deadlineAtMs?: number;
    timeoutMs?: number;
    onWaiting?: () => void;
  }) {
    let t = 0;
    const now = () => t;
    const sleep = async (ms: number) => {
      t += ms;
    };
    return waitForFormReady({ evaluate: async () => null } as never, {
      ...opts,
      timeoutMs: opts.timeoutMs ?? 150,
      now,
      sleep
    });
  }

  it('(a) 2nd recheck probe finds the form → ready, waiting activity emitted', async () => {
    // Not-ready probes carry fields: 0 — a formless page with several controls
    // counts as ready since the r18 formless rule (Ashby has no <form>).
    const probes = [
      { form: false, fields: 0 },
      { form: false, fields: 0 },
      { form: true, fields: 3 }
    ]; // fast poll x2, recheck +5s
    let waitingEvents = 0;
    const r = await waitWithClock({
      probe: async () => probes.shift() ?? { form: false, fields: 0 },
      deadlineAtMs: 60_000,
      onWaiting: () => {
        waitingEvents += 1;
      }
    });
    expect(r.ok).toBe(true);
    expect(r.ok && r.fields).toBe(3);
    expect(waitingEvents).toBe(1);
  });

  it('(b) rechecks exhaust inside the 60s deadline → guide-copy failure', async () => {
    let t = 0;
    const r = await waitForFormReady({ evaluate: async () => null } as never, {
      timeoutMs: 150,
      deadlineAtMs: 60_000,
      probe: async () => ({ form: false, fields: 0 }),
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      }
    });
    expect(r.ok).toBe(false);
    // Both rechecks ran (+5s and +7s after the fast poll) and the verdict
    // still landed INSIDE the opening deadline — never past it.
    expect(t).toBeLessThan(60_000);
    expect(userFacingFormFailure('no form found on page')).toBe(FORM_FAIL);
  });

  it('a deadline that falls short truncates the rechecks (never exceeds it)', async () => {
    let t = 0;
    const r = await waitForFormReady({ evaluate: async () => null } as never, {
      timeoutMs: 150,
      deadlineAtMs: 10_000,
      probe: async () => ({ form: false, fields: 0 }),
      now: () => t,
      sleep: async (ms: number) => {
        t += Math.min(ms, 10_000 - t); // clamp like a real timer would
      }
    });
    expect(r.ok).toBe(false);
    // The verdict lands at (or before) the outer deadline — never past it.
    expect(t).toBeLessThanOrEqual(10_000);
  });
});

describe('issue #248 — identical-failure circuit breaker', () => {
  it('(c) 3 identical failures trip: pause + message + rows paused (persisted)', async () => {
    const store = await tmpStore();
    enqueueTwo(store);
    const breaker = new FailureBreaker();
    expect(breaker.record(FORM_FAIL)).toBe(false);
    expect(breaker.record(FORM_FAIL)).toBe(false);
    expect(breaker.record(FORM_FAIL)).toBe(true);
    const paused = store.pauseQueued(BREAKER_MESSAGE);
    expect(paused.sort()).toEqual(['j1', 'j2']);
    const row = store.getByJobId('j1')!;
    expect(row.state).toBe('paused');
    expect(row.error).toBe(BREAKER_MESSAGE);
    // Persistence: a fresh store over the same db still sees the pause.
    const reopened = await ApplyStore.create(join(dirs[dirs.length - 1], 'apply.db'));
    expect(reopened.getByJobId('j1')!.state).toBe('paused');
    reopened.close();
    store.close();
  });

  it('(d) 3 different reasons never trip the breaker', () => {
    const breaker = new FailureBreaker();
    expect(breaker.record('login wall')).toBe(false);
    expect(breaker.record('page timed out')).toBe(false);
    expect(breaker.record(FORM_FAIL)).toBe(false);
    expect(breaker.record('no browser available')).toBe(false);
  });

  it('a different reason resets the streak', () => {
    const breaker = new FailureBreaker();
    expect(breaker.record(FORM_FAIL)).toBe(false);
    expect(breaker.record(FORM_FAIL)).toBe(false);
    expect(breaker.record('page timed out')).toBe(false);
    expect(breaker.record(FORM_FAIL)).toBe(false); // streak restarted, not 3rd
  });

  it('(e) Continue resumes the queue; Stop stops remaining', async () => {
    const store = await tmpStore();
    enqueueTwo(store);
    store.pauseQueued(BREAKER_MESSAGE);
    // Continue: paused → queued; the agent's queue picks them up again.
    const resumed = store.resumePaused();
    expect(resumed.sort()).toEqual(['j1', 'j2']);
    expect(store.queued().map((r) => r.job_id).sort()).toEqual(['j1', 'j2']);
    expect(store.getByJobId('j1')!.error).toBe('');
    // Stop: a paused row can be marked terminal (paused → cancelled).
    store.pauseQueued(BREAKER_MESSAGE);
    store.setState('j1', 'cancelled');
    expect(store.getByJobId('j1')!.state).toBe('cancelled');
    store.close();
  });
});
