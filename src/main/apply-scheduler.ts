/**
 * PR-J §Scheduling: the run loop consults this before starting the next job.
 * - per-domain concurrency 1 (global concurrency 1 already holds upstream)
 * - jittered 2–8 min gaps between applies
 * - daily cap (default 20, band 15–25)
 * - local-time window 8:00–22:00
 * Clock and RNG are injected so tests are deterministic.
 */
import { hostnameOf } from './apply-queue';

export interface SchedulerDeps {
  now: () => number;
  rng: () => number;
  /** Local calendar day key for the persisted-cap reset. */
  dayKeyOf: (t: number) => string;
  /** Local hour-of-day for the window check. */
  hourOf: (t: number) => number;
}

export const GAP_MIN_MS = 2 * 60_000;
export const GAP_MAX_MS = 8 * 60_000;
export const DAILY_CAP_DEFAULT = 20;
export const WINDOW_START_HOUR = 8;
export const WINDOW_END_HOUR = 22;

export type SchedulerDecision =
  | { ok: true }
  | {
      ok: false;
      waitMs: number;
      reason: 'gap' | 'domain-busy' | 'daily-cap' | 'window' | 'license';
    };

export interface ScheduledJob {
  url: string;
}

export class ApplyScheduler {
  private readonly deps: SchedulerDeps;
  private readonly dailyCap: number;
  /** Domain hostname → in-flight start time (ms epoch). */
  private busyDomains = new Map<string, number>();
  /** Last apply start (ms epoch) — gap source. */
  private lastStart = 0;
  private dayKey = '';
  private dayCount = 0;
  /** Persisted counter (wired to apply_meta by the run loop). */
  private persisted?: (count: number) => void;
  /**
   * v1.0 licensing gate (docs/DESIGN-auth-and-licensing.md §4.1): consulted
   * FIRST in canStart — a license refusal is not time-waitable, so it must
   * win over gap/window/cap waits. Returns the CURRENT validity (the flag is
   * off → always true, keeping the gate inert until the owner flips it).
   */
  private licenseOk?: () => boolean;

  constructor(
    deps: SchedulerDeps,
    dailyCap = DAILY_CAP_DEFAULT,
    persisted?: (count: number) => void,
    licenseOk?: () => boolean
  ) {
    this.deps = deps;
    this.dailyCap = dailyCap;
    this.persisted = persisted;
    this.licenseOk = licenseOk;
    // Lazily seeded by setDayCount on first consult; dayKey starts empty.
  }

  /** Restore today's count from persistence (apply_meta). */
  setDayCount(dayKey: string, count: number): void {
    if (this.deps.dayKeyOf(this.deps.now()) !== dayKey) return;
    this.dayKey = dayKey;
    this.dayCount = count;
  }

  /** Serialize today's count out (apply_meta persistence). */
  getDayCount(): { dayKey: string; count: number } {
    this.rollDay();
    return { dayKey: this.dayKey, count: this.dayCount };
  }

  private rollDay(): void {
    const key = this.deps.dayKeyOf(this.deps.now());
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.dayCount = 0;
    }
  }

  private gapMs(): number {
    const r = this.deps.rng();
    return GAP_MIN_MS + r * (GAP_MAX_MS - GAP_MIN_MS);
  }

  canStart(job: ScheduledJob): SchedulerDecision {
    // Licensing first: not a wait, a refusal (the caller surfaces it).
    if (this.licenseOk && !this.licenseOk()) {
      return { ok: false, waitMs: 0, reason: 'license' };
    }
    const t = this.deps.now();
    // Window first — never fire outside 8:00–22:00 local.
    const hour = this.deps.hourOf(t);
    if (hour < WINDOW_START_HOUR || hour >= WINDOW_END_HOUR) {
      return { ok: false, waitMs: 0, reason: 'window' };
    }
    this.rollDay();
    if (this.dayCount >= this.dailyCap) {
      return { ok: false, waitMs: 0, reason: 'daily-cap' };
    }
    // Per-domain concurrency 1.
    const domain = hostnameOf(job.url);
    if (domain && this.busyDomains.has(domain)) {
      return { ok: false, waitMs: 0, reason: 'domain-busy' };
    }
    if (this.lastStart > 0) {
      const elapsed = t - this.lastStart;
      const need = this.gapMs();
      if (elapsed < need) return { ok: false, waitMs: need - elapsed, reason: 'gap' };
    }
    return { ok: true };
  }

  recordStart(job: ScheduledJob, atMs: number): void {
    this.lastStart = atMs;
    this.rollDay();
    this.dayCount += 1;
    this.persisted?.(this.dayCount);
    const domain = hostnameOf(job.url);
    if (domain) this.busyDomains.set(domain, atMs);
  }

  recordEnd(job: ScheduledJob): void {
    const domain = hostnameOf(job.url);
    if (domain) this.busyDomains.delete(domain);
  }
}
