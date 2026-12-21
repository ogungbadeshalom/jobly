import { describe, it, expect } from 'vitest';
import { ApplyScheduler, SchedulerDeps } from '../src/main/apply-scheduler';

/**
 * PR-J §Scheduling: per-domain concurrency 1, jittered 2–8 min gaps between
 * jobs, daily cap ~15–25, local-time window 8:00–22:00. Clock/RNG injected.
 */

function fixedClock(start = Date.UTC(2026, 11, 21, 12, 0, 0)): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

function makeDeps(over: Partial<SchedulerDeps> = {}): SchedulerDeps {
  return {
    now: Date.now,
    rng: () => 0.5,
    dayKeyOf: (t: number) => new Date(t).toISOString().slice(0, 10),
    hourOf: (t: number) => new Date(t).getHours(),
    ...over
  };
}

const A = { url: 'https://boards.greenhouse.io/acme/jobs/1' };
const A2 = { url: 'https://boards.greenhouse.io/other/jobs/9' };
const B = { url: 'https://boards.greenhouse.io/acme/jobs/2' };
const C = { url: 'https://jobs.lever.co/other/jobs/3' };

describe('apply scheduler', () => {
  it('allows the first job immediately, requires a 2–8 min gap before the next', () => {
    const clock = fixedClock();
    const s = new ApplyScheduler(makeDeps({ now: clock.now }));
    expect(s.canStart(A)).toEqual({ ok: true });
    s.recordStart(A, clock.now());
    s.recordEnd(A);
    // rng 0.5 → mid-band gap (5 min).
    expect(s.canStart(C)).toEqual({ ok: false, waitMs: 5 * 60_000, reason: 'gap' });
  });

  it('gap stays inside the 2–8 minute band across rng extremes', () => {
    for (const rngVal of [0, 0.999]) {
      const clock = fixedClock();
      const s = new ApplyScheduler(makeDeps({ now: clock.now, rng: () => rngVal }));
      s.recordStart(A, clock.now());
      s.recordEnd(A);
      const v = s.canStart(C);
      expect(v.ok).toBe(false);
      const wait = (v as { waitMs: number }).waitMs;
      expect(wait).toBeGreaterThanOrEqual(2 * 60_000);
      expect(wait).toBeLessThanOrEqual(8 * 60_000);
    }
  });

  it('serializes same-domain jobs (second waits for first even past the gap)', () => {
    const clock = fixedClock();
    const s = new ApplyScheduler(makeDeps({ now: clock.now }));
    s.recordStart(A, clock.now());
    // advance past the gap; still in-flight on the same domain.
    clock.advance(10 * 60_000);
    expect(s.canStart(B)).toEqual({ ok: false, waitMs: 0, reason: 'domain-busy' });
    s.recordEnd(A);
    expect(s.canStart(B).ok).toBe(true);
  });

  it('different domains are independent (only the gap applies)', () => {
    const clock = fixedClock();
    const s = new ApplyScheduler(makeDeps({ now: clock.now }));
    s.recordStart(A, clock.now());
    s.recordEnd(A);
    clock.advance(8 * 60_000 + 1);
    expect(s.canStart(C).ok).toBe(true);
  });

  it('enforces the daily cap: 26th apply of the day queues for tomorrow', () => {
    const clock = fixedClock();
    const s = new ApplyScheduler(makeDeps({ now: clock.now, dayKeyOf: (t) => new Date(t).toISOString().slice(0, 10) }));
    for (let i = 0; i < 25; i++) {
      s.recordStart({ url: `https://x.io/job/${i}` }, clock.now());
      s.recordEnd({ url: `https://x.io/job/${i}` });
      clock.advance(8 * 60_000 + 1);
    }
    const v = s.canStart({ url: 'https://x.io/job/26' });
    expect(v.ok).toBe(false);
    expect(v).toMatchObject({ reason: 'daily-cap' });
  });

  it('cap counter resets on a new day', () => {
    const clock = fixedClock();
    let day = 0;
    const s = new ApplyScheduler(makeDeps({
      now: clock.now,
      dayKeyOf: () => `day-${day}`
    }));
    for (let i = 0; i < 25; i++) {
      s.recordStart({ url: `https://x.io/job/${i}` }, clock.now());
      s.recordEnd({ url: `https://x.io/job/${i}` });
      clock.advance(9 * 60_000);
    }
    day = 1;
    expect(s.canStart({ url: 'https://x.io/job/26' }).ok).toBe(true);
  });

  it('jobs outside 8:00–22:00 local wait for the next window', () => {
    const clock = fixedClock(Date.UTC(2026, 11, 21, 23, 0, 0)); // 23:00 UTC → hour 23 local for hourOf=23
    const s = new ApplyScheduler(makeDeps({ now: clock.now, hourOf: () => 23 }));
    const v = s.canStart(A);
    expect(v.ok).toBe(false);
    expect(v).toMatchObject({ reason: 'window' });
    // In-window works.
    const s2 = new ApplyScheduler(makeDeps({ hourOf: () => 9 }));
    expect(s2.canStart(A).ok).toBe(true);
  });
});
