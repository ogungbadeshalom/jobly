import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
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
 * CI verifies (this worktree cannot run vitest — electron binary check).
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
  });
});

describe('recoverLastRunCounts', () => {
  it('returns null for a missing or empty ledger', () => {
    expect(recoverLastRunCounts(join(dir, 'nope', 'run_outcomes.jsonl'))).toBeNull();
    expect(recoverLastRunCounts(runOutcomesFilePath(dir))).toBeNull();
  });

  it('counts the newest record per jobId (reversal: stop after fail)', () => {
    const file = runOutcomesFilePath(dir);
    appendRunOutcome(file, { jobId: 'a', title: '', company: '', outcome: 'failed', reason: 'x' });
    appendRunOutcome(file, { jobId: 'b', title: '', company: '', outcome: 'submitted', reason: '' });
    appendRunOutcome(file, { jobId: 'a', title: '', company: '', outcome: 'cancelled', reason: 'stop' });
    expect(recoverLastRunCounts(file)).toEqual({
      submitted: 1, failed: 0, skipped: 0, cancelled: 1, corrected: 0
    });
  });

  it('skips torn/corrupt lines and glues-on fragments', () => {
    const file = runOutcomesFilePath(dir);
    appendRunOutcome(file, { jobId: 'a', title: '', company: '', outcome: 'submitted', reason: '' });
    // simulate a kill mid-append: a glued fragment without its own \n
    const raw = readFileSync(file, 'utf8');
    writeFileSync(file, raw + '{"jobId":"torn","outcome":', 'utf8');
    appendRunOutcome(file, { jobId: 'c', title: '', company: '', outcome: 'skipped', reason: '' });
    const counts = recoverLastRunCounts(file);
    expect(counts).toEqual({ submitted: 1, failed: 0, skipped: 1, cancelled: 0, corrected: 0 });
  });

  // ── r20d/#458 integrity: the correction REVERSES the false claim — the
  // newest record per jobId wins, so a corrected false positive counts as
  // corrected, never as submitted.
  it('a correction reverses an earlier submitted claim (newest wins)', () => {
    const file = runOutcomesFilePath(dir);
    appendRunOutcome(file, { jobId: 'fp', title: 'Joko', company: 'Joko', outcome: 'submitted', reason: '' });
    appendRunOutcome(file, { jobId: 'fp', title: 'Joko', company: 'Joko', outcome: 'corrected', reason: 'r20 false positive — the form never posted' });
    const counts = recoverLastRunCounts(file);
    expect(counts!.submitted).toBe(0);
    expect(counts!.corrected).toBe(1);
  });
});
