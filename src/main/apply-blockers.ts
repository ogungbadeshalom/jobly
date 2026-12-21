import fs from 'node:fs';
import path from 'node:path';

/**
 * Persisted outstanding-blocker registry (Actify replication §1.4-2): the
 * human-in-the-loop blocker (CAPTCHA / OTP timeout) used to live only in
 * renderer state — a reload of the window lost the modal while the agent
 * still waited on its blockerWaiters promise. Main now owns the registry:
 * every blocker raised is written to `apply-state/outstanding_blockers.json`
 * in userData (tmp-file + rename, so the JSON is never torn), and cleared
 * when the user continues or the job's row leaves the blocker.
 *
 * On startup the renderer calls apply:get-outstanding-blockers and re-shows
 * any unresolved modal — Actify's OutstandingPromptRegistry +
 * get-outstanding-prompts 1:1.
 */

export interface OutstandingBlocker {
  jobId: string;
  kind: 'captcha' | 'otp-timeout' | 'needs-user';
  message: string;
  /** Raised-at timestamp (audit only). */
  t: number;
}

/** In-memory mirror; the file is the source of truth across restarts. */
export class OutstandingBlockerRegistry {
  private file: string;
  private blockers: Map<string, OutstandingBlocker> = new Map();

  constructor(userDataDir: string) {
    this.file = path.join(userDataDir, 'apply-state', 'outstanding_blockers.json');
    this.load();
  }

  /** Re-show these after a reload (or an app restart, if the main proc died). */
  outstanding(): OutstandingBlocker[] {
    return [...this.blockers.values()];
  }

  register(jobId: string, kind: OutstandingBlocker['kind'], message: string): void {
    this.blockers.set(jobId, { jobId, kind, message, t: Date.now() });
    this.persist();
  }

  /** Continue / resolve — clears by jobId. Idempotent. */
  clear(jobId: string): void {
    if (this.blockers.delete(jobId)) this.persist();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.file)) return;
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as
        | { blockers?: OutstandingBlocker[] }
        | unknown[];
      const list = Array.isArray(parsed) ? parsed : (parsed.blockers ?? []);
      for (const b of list as OutstandingBlocker[]) {
        if (b && typeof b.jobId === 'string' && typeof b.kind === 'string') {
          this.blockers.set(b.jobId, b);
        }
      }
    } catch {
      // corrupt/missing file = no outstanding blockers; a fresh write overwrites
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // tmp + rename: the file is never observed half-written.
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ blockers: this.outstanding() }), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      // persistence is best-effort; the in-memory registry still works
    }
  }
}
