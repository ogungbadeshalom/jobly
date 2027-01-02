/**
 * Issue #560 Feature 2 — the applications-usage counter that sits BESIDE the
 * license token (same directory as LicenseStore's license-token.json, plain
 * JSON — a usage count is not a secret, so no safeStorage).
 *
 * ONE source of truth: quota enforcement (the run-start gate), the bare-
 * command default clamp, and both UI counters (the composer chip + Settings
 * → Billing) all read THIS store. A corrupt or missing file reads as a fresh
 * counter (0) — a failed read must never lock the user out.
 *
 * The counter only ever grows in production (record ≥ 0); #264 wipe-all
 * removes the file with the rest of the userData dir.
 */

import { join } from 'node:path';

interface UsageRow {
  used: number;
  updatedAt: string;
}

export class LicenseUsageStore {
  private dir: string;
  private cache: number | undefined;

  constructor(dir: string) {
    this.dir = dir;
  }

  private get path(): string {
    return join(this.dir, 'license-usage.json');
  }

  private load(): number {
    if (this.cache !== undefined) return this.cache;
    try {
      const fs = require('node:fs') as typeof import('node:fs');
      if (fs.existsSync(this.path)) {
        const row = JSON.parse(fs.readFileSync(this.path, 'utf8')) as Partial<UsageRow>;
        if (typeof row.used === 'number' && Number.isFinite(row.used) && row.used >= 0) {
          this.cache = Math.floor(row.used);
          return this.cache;
        }
      }
    } catch {
      // Corrupt file → a fresh counter (documented; see header).
    }
    this.cache = 0;
    return this.cache;
  }

  private persist(used: number): void {
    const fs = require('node:fs') as typeof import('node:fs');
    fs.mkdirSync(this.dir, { recursive: true });
    const row: UsageRow = { used, updatedAt: new Date().toISOString() };
    fs.writeFileSync(this.path, JSON.stringify(row, null, 2), { mode: 0o600 });
    fs.chmodSync(this.path, 0o600);
    this.cache = used;
  }

  /** Applications recorded so far against the current license. */
  used(): number {
    return this.load();
  }

  /**
   * Record n completed applications. Returns the new total. Negative values
   * throw — usage can only grow (refunds/corrections are an owner action).
   */
  record(n: number): number {
    if (!Number.isInteger(n) || n < 0) {
      throw new Error('usage record must be a non-negative integer');
    }
    const next = this.load() + n;
    this.persist(next);
    return next;
  }

  /**
   * Applications left on an allowance. null = unlimited (v1 key / no quota).
   */
  remaining(allowance: number | null): number | null {
    if (allowance === null) return null;
    return Math.max(0, allowance - this.load());
  }

  /** Wipe (deactivate / full reset) — the counter restarts on re-activation. */
  reset(): void {
    const fs = require('node:fs') as typeof import('node:fs');
    try {
      fs.rmSync(this.path, { force: true });
    } catch {
      // already gone
    }
    this.cache = 0;
  }
}
