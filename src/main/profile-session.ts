// Issue #153 Phase 3 — CDP session persistence/reattach metadata.
//
// Ported concept (persist { profileName, targetId, port } so a later run can
// reattach instead of relaunching cold) from vercel-labs/agent-browser
// (Apache-2.0). Credit per RULES; no daemon plumbing copied.
//
// Storage: chrome-profile/session.json — the LAST run's CDP endpoint info:
// { profileId, port, targetIds, at }. Read+write are pure file ops (no DB),
// fully unit-testable. Liveness of the endpoint is checked by the caller
// (socket probe) — this module only handles the JSON contract and the
// staleness window math.
import fs from 'node:fs';
import path from 'node:path';

export interface SessionRecord {
  profileId: string;
  port: number;
  targetIds: string[];
  /** ISO timestamp of the persisted run. */
  at: string;
}

/** Default staleness window: 10 minutes. A session older than this is never
 * reattached (a fresh spawn is cheaper and safer than reattaching into a
 * half-torn-down browser). */
export const DEFAULT_SESSION_STALENESS_MS = 10 * 60 * 1000;

export function sessionFilePath(rootDir: string): string {
  return path.join(rootDir, 'session.json');
}

export function readSession(rootDir: string): SessionRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(sessionFilePath(rootDir), 'utf8'));
    if (
      raw &&
      typeof raw.profileId === 'string' &&
      typeof raw.port === 'number' &&
      Array.isArray(raw.targetIds) &&
      typeof raw.at === 'string'
    ) {
      return raw as SessionRecord;
    }
  } catch {
    // missing/corrupt — no session to reattach
  }
  return null;
}

export function writeSession(rootDir: string, record: SessionRecord): void {
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(sessionFilePath(rootDir), JSON.stringify(record, null, 2), 'utf8');
}

export function clearSession(rootDir: string): void {
  try {
    fs.rmSync(sessionFilePath(rootDir), { force: true });
  } catch {
    // nothing to clear
  }
}

/**
 * Is the persisted session fresh enough to reattach? Pure time math:
 *  - same profile id,
 *  - within the staleness window (default DEFAULT_SESSION_STALENESS_MS),
 *  - has at least one target id.
 */
export function isSessionFresh(
  record: SessionRecord,
  profileId: string,
  now: number = Date.now(),
  windowMs: number = DEFAULT_SESSION_STALENESS_MS
): boolean {
  if (record.profileId !== profileId) return false;
  if (record.targetIds.length === 0) return false;
  const at = Date.parse(record.at);
  if (Number.isNaN(at)) return false;
  return now - at <= windowMs;
}
