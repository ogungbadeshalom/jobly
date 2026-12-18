import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OutstandingBlockerRegistry } from '../src/main/apply-blockers';

/**
 * Persisted outstanding-blocker registry — pure fs logic, no Electron.
 * CI verifies (this worktree cannot run vitest — electron binary check).
 * Key scenario (spec test): register blocker → "restart" (new instance over
 * the same userData dir) → blocker still outstanding → re-shown.
 */

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jobly-blockers-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('OutstandingBlockerRegistry', () => {
  it('registers, lists and clears in-memory', () => {
    const r = new OutstandingBlockerRegistry(dir);
    expect(r.outstanding()).toEqual([]);
    r.register('job-1', 'captcha', 'CAPTCHA detected — solve it in the browser window');
    expect(r.outstanding()).toHaveLength(1);
    expect(r.outstanding()[0]).toMatchObject({ jobId: 'job-1', kind: 'captcha' });
    r.clear('job-1');
    expect(r.outstanding()).toEqual([]);
  });

  it('clear is idempotent', () => {
    const r = new OutstandingBlockerRegistry(dir);
    r.register('job-1', 'otp-timeout', 'no code found');
    r.clear('job-1');
    expect(() => r.clear('job-1')).not.toThrow();
    expect(r.outstanding()).toEqual([]);
  });

  it('simulate restart: a new instance over the same userData re-shows the blocker', () => {
    const first = new OutstandingBlockerRegistry(dir);
    first.register('job-1', 'captcha', 'solve it in the browser window');
    first.register('job-2', 'otp-timeout', 'check your inbox');
    // "restart" — the first instance is gone, a fresh one loads the file
    const second = new OutstandingBlockerRegistry(dir);
    expect(second.outstanding()).toHaveLength(2);
    expect(second.outstanding().map((b) => b.jobId).sort()).toEqual(['job-1', 'job-2']);
  });

  it('restart after clear does not resurrect a resolved blocker', () => {
    const first = new OutstandingBlockerRegistry(dir);
    first.register('job-1', 'captcha', 'msg');
    first.clear('job-1');
    const second = new OutstandingBlockerRegistry(dir);
    expect(second.outstanding()).toEqual([]);
  });

  it('persists as { blockers: [...] } JSON with no torn writes (tmp+rename)', () => {
    const r = new OutstandingBlockerRegistry(dir);
    r.register('job-1', 'captcha', 'msg');
    const file = join(dir, 'apply-state', 'outstanding_blockers.json');
    expect(existsSync(file)).toBe(true);
    expect(existsSync(file + '.tmp')).toBe(false);
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    expect(parsed.blockers).toHaveLength(1);
    expect(parsed.blockers[0].jobId).toBe('job-1');
  });

  it('a corrupt file loads as empty and is overwritten on next write', () => {
    const stateDir = join(dir, 'apply-state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'outstanding_blockers.json'), '{oops', 'utf8');
    const r = new OutstandingBlockerRegistry(dir);
    expect(r.outstanding()).toEqual([]);
    r.register('job-9', 'captcha', 'fresh');
    const second = new OutstandingBlockerRegistry(dir);
    expect(second.outstanding()).toHaveLength(1);
  });

  it('missing dir / fresh install loads empty without throwing', () => {
    const r = new OutstandingBlockerRegistry(join(dir, 'does-not-exist-yet'));
    expect(r.outstanding()).toEqual([]);
  });
});
