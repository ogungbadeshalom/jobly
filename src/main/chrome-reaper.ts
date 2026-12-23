// Issue #366 — orphan-Chrome reaper (defense in depth behind the driver's own
// teardown). Intermittently, Jobly-spawned chrome.exe processes survive a chat
// stop: a spawn that never got tracked (error path), a stop landing during
// OPENING (teardown races the launch), or Chrome handing the browser process
// off to a pid we never held. The reaper sweeps the gap:
//
//  - ONLY chrome.exe whose --user-data-dir points INSIDE Jobly's
//    chrome-profile root is a candidate. The user's own Chrome (a different
//    user-data-dir, or none at all) is NEVER touched — hard rule.
//  - Kills only when no run is live (the control-table gate from #340 —
//    autopilot_enabled is the run-live bit).
//  - Skips profile dirs with a FRESH reattach session (#153 Phase 3 keeps a
//    browser alive on purpose for ≤ DEFAULT_SESSION_STALENESS_MS).
//  - Kill order: browser processes only (no --type= flag); taskkill /T /F
//    takes the whole tree, so renderers/GPU children need no separate kill.
//
// Runs once at startup (leftovers from a previous session — run.json's
// chromePid hint was always 0, so the #340 hint sweep could never fire) and
// every 30s while the app is open.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readSession, isSessionFresh } from './profile-session';

export interface ChromeProc {
  pid: number;
  cmd: string;
}

export interface ChromeReaperDeps {
  listChrome(): ChromeProc[];
  killTree(pid: number): void;
  /** Control-table run-live gate: a live run owns its browser — sweep nothing. */
  runLive(): boolean;
  /** Dirs the reaper must leave alone (fresh reattach sessions). */
  protectedDirs?: () => string[];
}

/** Normalize a Windows path for comparison: backslashes, no trailing sep, lowercased. */
function normPath(p: string): string {
  return p.replace(/[/\\]+/g, '\\').replace(/\\+$/, '').toLowerCase();
}

/**
 * Extract the --user-data-dir value from a chrome command line and return it
 * (normalized) ONLY when it lives inside Jobly's chrome-profile root — the
 * fingerprint of a Jobly-spawned browser. Anything else (the user's own
 * profile dir, no flag at all, a sibling dir that merely prefix-matches the
 * root) returns null: never a kill candidate.
 */
export function joblyUserDataDir(cmd: string, profileRoot: string): string | null {
  const m = cmd.match(/--user-data-dir=(?:"([^"]*)"|(\S*))/);
  if (!m) return null;
  const value = m[1] ?? m[2];
  if (!value) return null;
  const root = normPath(profileRoot);
  const dir = normPath(value);
  if (dir === root || dir.startsWith(root + '\\')) return dir;
  return null;
}

/**
 * One reaper pass. Returns how many browser processes were killed. The gate
 * short-circuits first: while a run is live the sweep does nothing at all.
 */
export async function reapOrphanChrome(
  profileRoot: string,
  deps: ChromeReaperDeps
): Promise<number> {
  if (deps.runLive()) return 0;
  const protectedSet = new Set((deps.protectedDirs?.() ?? []).map(normPath));
  const killed = new Set<number>();
  for (const proc of deps.listChrome()) {
    const dir = joblyUserDataDir(proc.cmd, profileRoot);
    if (!dir) continue; // not Jobly's — never kill
    if (protectedSet.has(dir)) continue; // fresh reattach session — intentional keep-alive
    if (/--type=/.test(proc.cmd)) continue; // browser child — the tree-kill covers it
    if (killed.has(proc.pid)) continue;
    try {
      deps.killTree(proc.pid);
      killed.add(proc.pid);
    } catch {
      // already gone
    }
  }
  return killed.size;
}

/**
 * Profile dirs under the root whose session.json is fresh enough to reattach
 * — the #153 Phase-3 keep-alive window the reaper must respect.
 */
export function protectedProfileDirs(profileRoot: string): string[] {
  try {
    return fs
      .readdirSync(profileRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(profileRoot, d.name))
      .filter((dir) => {
        const session = readSession(dir);
        return !!session && isSessionFresh(session, session.profileId);
      });
  } catch {
    return [];
  }
}

/** Production enumeration: chrome.exe pids + full command lines. */
export function listChromeProcesses(): ChromeProc[] {
  try {
    const out = execSync(
      'powershell -NoProfile -Command ' +
        '"Get-CimInstance Win32_Process -Filter \\"Name=\'chrome.exe\'\\" ' +
        '| Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"',
      { stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }
    ).toString().trim();
    if (!out) return [];
    const parsed = JSON.parse(out) as
      | { ProcessId: number; CommandLine: string }
      | Array<{ ProcessId: number; CommandLine: string }>;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list
      .filter((p) => Number.isFinite(p?.ProcessId))
      .map((p) => ({ pid: p.ProcessId, cmd: p.CommandLine ?? '' }));
  } catch {
    // enumeration is best-effort — an empty list sweeps nothing
    return [];
  }
}

/** Production kill: tree-kill the browser process (renderers ride along). */
export function killTreePid(pid: number): void {
  try {
    execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore', timeout: 15_000 });
  } catch {
    // already dead — taskkill exits non-zero when no such process exists
  }
}
