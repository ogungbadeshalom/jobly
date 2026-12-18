/**
 * Actify replication #4 — profile-in-use pre-flight.
 * BEFORE starting an apply run, check whether the designated Chrome profile
 * snapshot dir is locked by a live browser (Singleton* lock artifacts in the
 * user-data-dir). A locked dir would otherwise surface as a mid-run failure
 * on job 1 ("Opening in existing browser session") — see apply-agent.ts B1.
 *
 * Pure file ops (mirrors profile-session.ts conventions): no Electron, no
 * db, fully unit-testable. The pre-flight BLOCKS the start — it never kills
 * or swaps the profile.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Marker returned in apply:start's `blocked` array when the profile is locked. */
export const PROFILE_IN_USE_BLOCK = 'profile-in-use';

/**
 * True when the dir contains any Chrome Singleton* lock artifact. Chrome
 * holds these for the lifetime of the process owning the user-data-dir;
 * the snapshot copy skips them (apply-agent.copyProfileSnapshot), so their
 * presence means a live browser is using THIS dir right now.
 */
export function isProfileDirLocked(profileDir: string): boolean {
  try {
    if (!fs.existsSync(profileDir)) return false;
    return fs
      .readdirSync(profileDir)
      .some((name) => /^singleton/i.test(name));
  } catch {
    return false;
  }
}

/** True when any of the candidate profile dirs is locked. */
export function anyProfileDirLocked(dirs: string[]): boolean {
  return dirs.some((d) => isProfileDirLocked(d));
}

/** Human message for the pre-flight blocker (chat + UI). */
export function profileInUseMessage(): string {
  return 'Chrome profile in use — close other Jobly-launched Chrome windows, then retry.';
}
