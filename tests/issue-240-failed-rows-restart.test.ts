// Issue #240: failed rows vanish after restart — no Failed status, no
// Retry/Remove, empty job logs (ledger/UI desync).
//
// Guide §6/§8 contract: "Failed rows stay in the Applications tab with Retry
// and Remove buttons" and "View log shows exactly what happened" — both must
// survive quit + relaunch. These tests reproduce the exact startup sequence
// of initStore() (src/main/index.ts): recoverInterrupted →
// sweepStaleLoopbackRows (issue #240 removed the clearStaleFailures sweep).
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyJobLogBuffer } from '../src/main/apply-job-logs';

const dirs: string[] = [];
function newDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-240-'));
  dirs.push(dir);
  return join(dir, 'apply.db');
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = (id: string) => ({
  id,
  title: `Role ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse'
});

/** The startup recovery sequence from initStore(), applied to a fresh instance. */
function startupSequence(store: ApplyStore): void {
  store.recoverInterrupted();
  store.sweepStaleLoopbackRows();
}

describe('issue #240: failed rows survive restart', () => {
  it('keeps failed rows (with their error reason) after quit + relaunch', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue(JOB('perkins-1'));
    first.enqueue(JOB('mercy-1'));
    first.enqueue(JOB('keep-queued'));
    first.setState('perkins-1', 'failed', 'Application form did not load');
    first.setState('mercy-1', 'failed', 'Application form did not load');
    first.close();

    // relaunch: same db, fresh store, the exact initStore startup sequence
    const second = await ApplyStore.create(dbPath);
    startupSequence(second);

    const failed = second.list().filter((r) => r.state === 'failed');
    expect(failed.map((r) => r.job_id).sort()).toEqual(['mercy-1', 'perkins-1']);
    for (const row of failed) {
      expect(row.error).toBe('Application form did not load');
      // Retry path stays legal for the recovery loop: failed -> queued
      expect(() => second.setState(row.job_id, 'queued')).not.toThrow();
      second.setState(row.job_id, 'failed', row.error);
    }
    // Remove path stays available too (terminal rows are removable)
    expect(() => second.removeRow('mercy-1')).not.toThrow();
    second.close();
  });

  it('keeps cancelled rows after restart (Remove is the user\'s clear path)', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue(JOB('cancel-1'));
    first.setState('cancel-1', 'filling');
    first.setState('cancel-1', 'cancelled', 'run stopped');
    first.close();

    const second = await ApplyStore.create(dbPath);
    startupSequence(second);
    const row = second.getByJobId('cancel-1');
    expect(row).toBeDefined();
    expect(row!.state).toBe('cancelled');
    second.close();
  });

  it('recovery-swept interrupted rows still survive (issue #129 H3 unchanged)', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue(JOB('midfill'));
    first.setState('midfill', 'filling');
    first.close();

    const second = await ApplyStore.create(dbPath);
    startupSequence(second);
    const row = second.getByJobId('midfill');
    expect(row).toBeDefined();
    expect(row!.state).toBe('failed');
    second.close();
  });
});

describe('issue #240: per-job logs survive restart', () => {
  it('returns the persisted log in a NEW buffer instance (relaunched app)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-240-logs-'));
    dirs.push(dir);
    const run = join(dir, 'job-logs');

    const session1 = new ApplyJobLogBuffer(undefined, run);
    session1.append('perkins-1', 'info', 'Opening application page');
    session1.append('perkins-1', 'error', 'Application form did not load');

    // app quit → relaunch: a fresh main process with the same userData dir
    const session2 = new ApplyJobLogBuffer(undefined, run);
    const log = session2.tail('perkins-1');
    expect(log.map((e) => e.message)).toEqual([
      'Opening application page',
      'Application form did not load'
    ]);
  });
});
