// Issue #240 (supersedes issue #112 defect 4): failed/cancelled queue rows
// from a previous session MUST persist across restart — the guide §6/§8
// contract is "Failed rows stay in the Applications tab with Retry and Remove
// buttons". The old startup sweep deleted them, which broke the recovery
// loop (fail → see why → Retry) and desynced the durable run-outcomes ledger
// from the UI. Failed/cancelled rows are the user's to clear via Retry or
// Remove; the startup sequence (recoverInterrupted → sweepStaleLoopbackRows)
// keeps them.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';

const dirs: string[] = [];
function newDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-stale-sweep-'));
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

describe('failed/cancelled rows survive restart (issue #240)', () => {
  it('keeps failed and cancelled rows from the previous session', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue(JOB('j1'));
    first.enqueue(JOB('j2'));
    first.enqueue(JOB('j3'));
    first.setState('j1', 'failed', 'some playwright error');
    first.setState('j2', 'filling');
    first.setState('j2', 'cancelled');
    first.close();

    const second = await ApplyStore.create(dbPath);
    startupSequence(second);
    expect(second.getByJobId('j1')!.state).toBe('failed');
    expect(second.getByJobId('j1')!.error).toBe('some playwright error');
    expect(second.getByJobId('j2')!.state).toBe('cancelled');
    expect(second.list().map((r) => r.job_id).sort()).toEqual(['j1', 'j2', 'j3']);
    second.close();
  });

  it('never touches submitted rows (history) or active queued rows', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue(JOB('j1'));
    first.enqueue(JOB('j2'));
    first.setState('j1', 'filling');
    first.setState('j1', 'awaiting-review');
    first.setState('j1', 'submitted');
    first.close();

    const second = await ApplyStore.create(dbPath);
    startupSequence(second);
    expect(second.list().map((r) => r.state)).toEqual(['submitted', 'queued']);
    second.close();
  });

  it('still sweeps stale loopback rows (session-scoped ports die with the app)', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue({ ...JOB('loop'), url: 'http://127.0.0.1:4321/apply' });
    first.setState('loop', 'failed', 'boom');
    first.close();

    const second = await ApplyStore.create(dbPath);
    startupSequence(second);
    expect(second.getByJobId('loop')).toBeUndefined();
    second.close();
  });
});
