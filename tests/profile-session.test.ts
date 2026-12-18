import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readSession,
  writeSession,
  clearSession,
  isSessionFresh,
  sessionFilePath,
  SessionRecord
} from '../src/main/profile-session';

/**
 * Issue #153 Phase 3 — session.json write/read/staleness. Pure file+time
 * logic; endpoint liveness is the caller's job.
 */

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jobly-sess-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const rec = (over: Partial<SessionRecord> = {}): SessionRecord => ({
  profileId: 'work',
  port: 9333,
  targetIds: ['T1'],
  at: new Date().toISOString(),
  ...over
});

describe('session.json', () => {
  it('round-trips write → read', () => {
    const r = rec({ targetIds: ['A', 'B'] });
    writeSession(root, r);
    expect(readSession(root)).toEqual(r);
    expect(sessionFilePath(root)).toBe(join(root, 'session.json'));
  });

  it('read returns null on missing/corrupt file', () => {
    expect(readSession(root)).toBeNull();
    const { writeFileSync } = require('node:fs') as typeof import('node:fs');
    writeFileSync(join(root, 'session.json'), '{oops', 'utf8');
    expect(readSession(root)).toBeNull();
  });

  it('clearSession removes the file', () => {
    writeSession(root, rec());
    clearSession(root);
    expect(readSession(root)).toBeNull();
    clearSession(root); // idempotent, no throw
  });
});

describe('isSessionFresh', () => {
  it('same profile + young session + targets = fresh', () => {
    expect(isSessionFresh(rec(), 'work', Date.now())).toBe(true);
  });

  it('different profile is never fresh', () => {
    expect(isSessionFresh(rec(), 'other', Date.now())).toBe(false);
  });

  it('older than the window is stale', () => {
    const at = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    expect(isSessionFresh(rec({ at }), 'work', Date.now())).toBe(false);
  });

  it('empty target list / unparseable timestamp is stale', () => {
    expect(isSessionFresh(rec({ targetIds: [] }), 'work', Date.now())).toBe(false);
    expect(isSessionFresh(rec({ at: 'nope' }), 'work', Date.now())).toBe(false);
  });
});
