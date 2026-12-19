// Issue #273 — seen-store persistence: a JSON file in userData keyed by the
// seen job ids + last sweep time. File-backed (apply-state/ pattern: tmp +
// rename, corrupt/missing → fresh state). Load/save are the unit under test.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSeenState, saveSeenState } from '../src/main/seen-store';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'jobly-seen-'));
  dirs.push(d);
  return d;
}

describe('#273 seen-store persistence', () => {
  it('missing file → empty state (fresh install)', () => {
    const s = loadSeenState(tmpDir());
    expect(s.seenIds).toEqual([]);
    expect(s.lastSweepAt).toBeNull();
  });

  it('save then load round-trips ids and timestamp', () => {
    const dir = tmpDir();
    saveSeenState(dir, { seenIds: ['a', 'b'], lastSweepAt: 1700000000000 });
    const s = loadSeenState(dir);
    expect(s.seenIds).toEqual(['a', 'b']);
    expect(s.lastSweepAt).toBe(1700000000000);
    expect(existsSync(join(dir, 'apply-state', 'fresh_seen.json'))).toBe(true);
  });

  it('corrupt file → empty state, never a throw', () => {
    const dir = tmpDir();
    const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(join(dir, 'apply-state'), { recursive: true });
    writeFileSync(join(dir, 'apply-state', 'fresh_seen.json'), '{not json');
    const s = loadSeenState(dir);
    expect(s.seenIds).toEqual([]);
  });

  it('save writes atomically (tmp file gone after save)', () => {
    const dir = tmpDir();
    saveSeenState(dir, { seenIds: ['x'], lastSweepAt: 1 });
    expect(existsSync(join(dir, 'apply-state', 'fresh_seen.json.tmp'))).toBe(false);
  });
});
