import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { readRunHint, sanitizeRunHint, sweepOrphan, writeRunHint } from '../src/main/run-orphan';

/**
 * Security audit 2026-12-28: run.json pid fields reach Windows shell commands
 * (tasklist / powershell / taskkill) via the probe closures in index.ts. The
 * hint is sanitized at read time — a non-numeric pid can never reach execSync.
 */

describe('sanitizeRunHint', () => {
  it('accepts a valid hint unchanged', () => {
    const hint = { run_id: 'run-1', epoch: 3, pid: 42, chromePid: 6789, chromeCreateTime: 123 };
    expect(sanitizeRunHint(hint)).toEqual(hint);
  });

  it('rejects a string pid (the shell-injection shape)', () => {
    expect(
      sanitizeRunHint({ run_id: 'run-1', epoch: 3, pid: 42, chromePid: '1 & calc', chromeCreateTime: 123 })
    ).toBeNull();
  });

  it('rejects missing / non-finite / object pid fields', () => {
    expect(sanitizeRunHint({ run_id: 'r', epoch: 1, pid: 1, chromeCreateTime: 1 })).toBeNull();
    expect(sanitizeRunHint({ run_id: 'r', epoch: 1, pid: 1, chromePid: NaN, chromeCreateTime: 1 })).toBeNull();
    expect(sanitizeRunHint({ run_id: 'r', epoch: 1, pid: 1, chromePid: {}, chromeCreateTime: 1 })).toBeNull();
    expect(sanitizeRunHint({ run_id: 'r', epoch: 1, pid: 1, chromePid: Infinity, chromeCreateTime: 1 })).toBeNull();
    expect(sanitizeRunHint({ run_id: 'r', epoch: 1, pid: 1, chromePid: 2 })).toBeNull();
  });

  it('rejects non-object JSON payloads', () => {
    expect(sanitizeRunHint(null)).toBeNull();
    expect(sanitizeRunHint([1, 2])).toBeNull();
    expect(sanitizeRunHint('run-1')).toBeNull();
  });

  it('fills defaults for a non-numeric epoch and non-string run_id without rejecting', () => {
    const out = sanitizeRunHint({ pid: 1, chromePid: 2, chromeCreateTime: 3, epoch: 'x', run_id: 9 });
    expect(out).toEqual({ run_id: '', epoch: 0, pid: 1, chromePid: 2, chromeCreateTime: 3 });
  });
});

describe('readRunHint / sweepOrphan on a poisoned hint file', () => {
  it('readRunHint returns null for a file with a string pid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-poison-'));
    const file = join(dir, 'run.json');
    writeFileSync(
      file,
      JSON.stringify({ run_id: 'run-9', epoch: 1, pid: 42, chromePid: '1 & start calc', chromeCreateTime: 5 })
    );
    expect(readRunHint(file)).toBeNull();
  });

  it('sweepOrphan never calls a probe with a non-number pid', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-poison2-'));
    const file = join(dir, 'run.json');
    // Bypass writeRunHint to simulate a tampered file directly.
    writeFileSync(
      file,
      JSON.stringify({ run_id: 'run-9', epoch: 1, pid: 42, chromePid: '1 & start calc', chromeCreateTime: 5 })
    );
    const seen: unknown[] = [];
    const store = {
      getControl: () => ({ autopilot_enabled: 0, stop_epoch: 1 }),
      list: () => []
    };
    const cleared = await sweepOrphan(file, store, {
      pidAlive: (pid) => {
        seen.push(['pidAlive', pid]);
        return true;
      },
      chromeCreateTime: (pid) => {
        seen.push(['createTime', pid]);
        return 5;
      },
      killTree: (pid) => {
        seen.push(['killTree', pid]);
      }
    });
    // The poisoned hint is dropped wholesale: nothing probed, nothing killed,
    // and the sweep treats the file as absent (still clears the hint file —
    // the DB, not run.json, is the authority for state).
    expect(seen).toEqual([]);
    expect(cleared).toBe(false);
  });

  it('a valid hint still flows through (regression guard)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-valid-'));
    const file = join(dir, 'run.json');
    writeRunHint(file, { run_id: 'run-1', epoch: 3, pid: 42, chromePid: 111, chromeCreateTime: 123 });
    const killed: number[] = [];
    const store = {
      getControl: () => ({ autopilot_enabled: 0, stop_epoch: 3 }),
      list: () => []
    };
    const cleared = await sweepOrphan(file, store, {
      pidAlive: () => true,
      chromeCreateTime: () => 123,
      killTree: (pid) => killed.push(pid)
    });
    expect(cleared).toBe(true);
    expect(killed).toEqual([111]);
  });
});
