import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';

/**
 * PR-B (docs/control-plane-safety-design.md §2): run.json is a HINT file for
 * orphan cleanup at startup only — the DB is the authority for state. Written
 * when a run starts; swept once at app launch.
 */
export interface RunHint {
  run_id: string;
  epoch: number;
  pid: number;
  chromePid: number;
  chromeCreateTime: number;
}

export function writeRunHint(file: string, hint: RunHint): void {
  writeFileSync(file, JSON.stringify(hint));
}

export function readRunHint(file: string): RunHint | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as RunHint;
  } catch {
    return null;
  }
}

export interface OrphanProbe {
  /** Is the chrome PID alive at all? */
  pidAlive(pid: number): boolean;
  /** The process creation time for the chrome PID (PID-reuse guard). */
  chromeCreateTime(pid: number): number | undefined;
  killTree(pid: number): void;
}

/**
 * Sweep a leftover Chrome from a previous run. Kill ONLY when: the chrome PID
 * is alive AND its creation time matches the hint (PID reuse on Windows makes
 * this mandatory) AND the DB shows no active run claiming that epoch. Then
 * delete the hint. The owner PID is not killed — a live app rewrites the hint
 * on its next run start anyway.
 */
export async function sweepOrphan(
  file: string,
  store: { getControl(): { autopilot_enabled: number; stop_epoch: number }; list(): Array<{ state: string; epoch: number; run_id: string }> },
  probe: OrphanProbe
): Promise<boolean> {
  const hint = readRunHint(file);
  if (!hint) return false;
  let cleared = false;
  const activeRunClaimsEpoch = store
    .list()
    .some((r) => (r.state === 'filling' || r.state === 'awaiting-review') && r.run_id === hint.run_id);
  if (!activeRunClaimsEpoch) {
    if (
      probe.pidAlive(hint.chromePid) &&
      probe.chromeCreateTime(hint.chromePid) === hint.chromeCreateTime
    ) {
      try {
        probe.killTree(hint.chromePid);
      } catch {
        // already gone
      }
    }
    cleared = true;
  }
  if (cleared) {
    try {
      unlinkSync(file);
    } catch {
      // gone already
    }
  }
  return cleared;
}
