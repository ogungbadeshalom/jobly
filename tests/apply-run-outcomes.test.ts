import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendRunOutcome,
  recoverLastRunCounts,
  outcomeForState,
  runOutcomesFilePath
} from '../src/main/apply-run-outcomes';

/**
 * Durable run-outcomes ledger — pure file + mapping logic, no Electron.
 * CI verifies (this worktree has no node_modules to run vitest locally).
 */

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jobly-run-outcomes-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('outcomeForState', () => {
  it('maps terminal states to ledger outcomes', () => {
    expect(outcomeForState('submitted', '', false)).toBe('submitted');
    expect(outcomeForState('failed', 'no form found', false)).toBe('failed');
    expect(outcomeForState('cancelled', '', false)).toBe('cancelled');
  });

  it('queued + excluded (global stop) → skipped; plain queued → no record', () => {
    expect(outcomeForState('queued', '', true)).toBe('skipped');
    expect(outcomeForState('queued', '', false)).toBeNull();
    // filling/awaiting-review are mid-flight — the ledger only logs terminals
    expect(outcomeForState('filling', '', false)).toBeNull();
    expect(outcomeForState('awaiting-review', '', false)).toBeNull();
  });
});

describe('appendRunOutcome', () => {
  it('appends one JSON line per outcome with a timestamp', () => {
    const file = runOutcomesFilePath(dir);
    appendRunOutcome(file, {
      jobId: 'j1', title: 'Dev', company: 'Acme', outcome: 'submitted', reason: ''
    });
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    const rec = JSON.parse(lines[0]);
    expect(rec.jobId).toBe('j1');
    expect(rec.outcome).toBe('submitted');
    expect(typeof rec.t).toBe('number');
  });

  it('never throws when the target path is not a writable directory', () => {
    // "x" is a FILE — mkdirSync under it must fail, and append swallows it.
    const blocker = join(dir, 'x');
    writeFileSync(blocker, 'not a dir', 'utf8');
    const file = join(blocker, 'run_outcomes.jsonl');
    expect(() =>
      appendRunOutcome(file, { jobId: 'j', title: '', company: '', outcome: 'failed', reason: '' })
    ).not.toThrow();
    expect(existsSync(file)).toBe(false);
  });
});

describe('recoverLastRunCounts', () => {
  it('returns null when no ledger exists', () => {
    expect(recoverLastRunCounts(join(dir, 'run_outcomes.jsonl'))).toBeNull();
  });

  it('counts one record per outcome', () => {
    const file = runOutcomesFilePath(dir);
    appendRunOutcome(file, { jobId: 'a', title: '', company: '', outcome: 'submitted', reason: '' });
    appendRunOutcome(file, { jobId: 'b', title: '', company: '', outcome: 'failed', reason: 'no form' });
    appendRunOutcome(file, { jobId: 'c', title: '', company: '', outcome: 'skipped', reason: 'excluded' });
    expect(recoverLastRunCounts(file)).toEqual({
      submitted: 1, failed: 1, skipped: 1, cancelled: 0
    });
  });

  it('reversal: newest record per jobId wins (stop reverses a failure)', () => {
    const file = runOutcomesFilePath(dir);
    appendRunOutcome(file, { jobId: 'a', title: '', company: '', outcome: 'failed', reason: 'timeout' });
    appendRunOutcome(file, { jobId: 'a', title: '', company: '', outcome: 'cancelled', reason: 'user stopped the run' });
    appendRunOutcome(file, { jobId: 'b', title: '', company: '', outcome: 'submitted', reason: '' });
    expect(recoverLastRunCounts(file)).toEqual({
      submitted: 1, failed: 0, skipped: 0, cancelled: 1
    });
  });

  it('skips corrupt (torn) lines and still recovers the rest', () => {
    const file = runOutcomesFilePath(dir);
    appendRunOutcome(file, { jobId: 'a', title: '', company: '', outcome: 'submitted', reason: '' });
    // simulate a kill mid-write: append a torn line directly
    writeFileSync(file, '{"jobId":"b","outco', { flag: 'a' });
    appendRunOutcome(file, { jobId: 'c', title: '', company: '', outcome: 'failed', reason: 'x' });
    expect(recoverLastRunCounts(file)).toEqual({
      submitted: 1, failed: 1, skipped: 0, cancelled: 0
    });
  });

  it('empty ledger file → null', () => {
    const file = join(dir, 'run_outcomes.jsonl');
    writeFileSync(file, '', 'utf8');
    expect(recoverLastRunCounts(file)).toBeNull();
  });
});
