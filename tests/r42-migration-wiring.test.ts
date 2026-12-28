import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';

/**
 * r42 — the ensureJobDescriptionColumn migration WIRING (the QA-session
 * finding): the migration was defined but never called from migrate(), so
 * every PRE-r42 ledger (an existing applications table without the
 * job_description column) failed apply:start with "table applications has
 * no column named job_description" — the enqueue's INSERT references the
 * column the old table never got. The live fix ran the ALTER on the owner's
 * DB by hand; this test pins the PRODUCT fix: the migration runs at store
 * creation, every ledger shape gets the column, and the current-ledger path
 * is a no-op.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Rebuild the store's applications table to the PRE-r42 shape: the same
 * schema minus the job_description column (the r42-era CHECK — skipped
 * present — is kept; that state predates #491, not #489). */
function downgradeToPreR42(store: ApplyStore): void {
  store.dbRun(`
    CREATE TABLE applications_pre42 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      url TEXT NOT NULL,
      source TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued','filling','awaiting-review','submitted','interview','failed','cancelled','paused','unknown-submit','skipped')),
      error TEXT NOT NULL DEFAULT '',
      excluded INTEGER NOT NULL DEFAULT 0,
      interview_preview TEXT NOT NULL DEFAULT '',
      fit_score INTEGER,
      ce_fit_score INTEGER,
      ats TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO applications_pre42 (id, job_id, title, company, url, source, state, error, excluded, interview_preview, fit_score, ce_fit_score, ats, created_at, updated_at)
      SELECT id, job_id, title, company, url, source, state, error, excluded, interview_preview, fit_score, ce_fit_score, ats, created_at, updated_at FROM applications;
    DROP TABLE applications;
    ALTER TABLE applications_pre42 RENAME TO applications;
  `);
}

describe('r42 — the ensureJobDescriptionColumn migration is WIRED into the startup path', () => {
  it('a PRE-r42 ledger (no job_description column) migrates at store creation — apply:start succeeds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-migr-'));
    dirs.push(dir);
    const path = join(dir, 'apply.db');

    // Build the PRE-r42 ledger: the old shape, one real row, flushed to disk.
    const old = await ApplyStore.create(path);
    downgradeToPreR42(old);
    old.dbRun(
      `INSERT INTO applications (job_id, title, company, url, source, state)
       VALUES ('legacy-1', 'Waymo Role', 'Waymo', 'https://jobs.greenhouse.io/waymo/j/2', 'greenhouse', 'queued')`
    );
    old.close();

    // Re-open: the startup migration must add the column WITHOUT losing the
    // row — then apply:start's enqueue (which references job_description)
    // succeeds instead of failing with "no column named job_description".
    const store = await ApplyStore.create(path);
    expect(store.getByJobId('legacy-1')!.title).toBe('Waymo Role'); // the row survived the migration
    expect(() =>
      store.enqueue({
        id: 'legacy-1',
        title: 'Waymo Role',
        company: 'Waymo',
        url: 'https://jobs.greenhouse.io/waymo/j/2',
        source: 'greenhouse',
        jobDescription: 'We are hiring a Senior Backend Engineer. Strong Node.js and PostgreSQL required.'
      })
    ).not.toThrow();
    expect(store.getByJobId('legacy-1')!.jobDescription).toBe(
      'We are hiring a Senior Backend Engineer. Strong Node.js and PostgreSQL required.'
    );
    store.close();
  });

  it('a CURRENT ledger (the column present) — the migration is a no-op and the data is intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-migr-'));
    dirs.push(dir);
    const path = join(dir, 'apply.db');

    const first = await ApplyStore.create(path);
    first.enqueue({
      id: 'cur-1',
      title: 'Role',
      company: 'Co',
      url: 'https://ats.example/cur',
      source: 'ashby',
      jobDescription: 'We are hiring. Strong Node.js required.'
    });
    first.close();

    // Re-open: the migration runs again (no-op on the current shape) and the
    // stored description survives.
    const store = await ApplyStore.create(path);
    expect(store.getByJobId('cur-1')!.jobDescription).toBe('We are hiring. Strong Node.js required.');
    expect(() =>
      store.enqueue({
        id: 'cur-2',
        title: 'Role 2',
        company: 'Co 2',
        url: 'https://ats.example/cur-2',
        source: 'ashby',
        jobDescription: 'Second description'
      })
    ).not.toThrow();
    expect(store.getByJobId('cur-2')!.jobDescription).toBe('Second description');
    store.close();
  });
});
