/**
 * Issue #273: seen-store — the durable memory of which job ids previous
 * fresh-match sweeps already surfaced. One JSON file in userData
 * (apply-state/fresh_seen.json, same tmp+rename pattern as
 * search-error-state.ts). Corrupt/missing file = fresh state.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface SeenState {
  seenIds: string[];
  lastSweepAt: number | null;
}

function seenFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'apply-state', 'fresh_seen.json');
}

/** Load the seen state; missing/corrupt file → empty state. Never throws. */
export function loadSeenState(userDataDir: string): SeenState {
  try {
    const file = seenFilePath(userDataDir);
    if (!fs.existsSync(file)) return { seenIds: [], lastSweepAt: null };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SeenState>;
    return {
      seenIds: Array.isArray(parsed.seenIds) ? parsed.seenIds.filter((id) => typeof id === 'string') : [],
      lastSweepAt: typeof parsed.lastSweepAt === 'number' ? parsed.lastSweepAt : null
    };
  } catch {
    return { seenIds: [], lastSweepAt: null };
  }
}

/** Persist atomically (tmp + rename); a failed write is best-effort silent. */
export function saveSeenState(userDataDir: string, state: SeenState): void {
  try {
    const file = seenFilePath(userDataDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ seenIds: state.seenIds, lastSweepAt: state.lastSweepAt }), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // persistence is best-effort; the in-memory sweep still works
  }
}
