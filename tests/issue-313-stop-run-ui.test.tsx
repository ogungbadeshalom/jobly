// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyPanel } from '../src/renderer/ApplyPanel';
import { JobsModal, Job } from '../src/renderer/JobsModal';

/**
 * Issue #313: after "Stop entire run", the Jobs-for-you panel shows the queued
 * jobs as "Queued" (footer: "5 queued") while the Applications tab shows
 * "5 in queue" disabled with every row as "Won't apply" — no Re-include, no
 * #244 explainer. Two surfaces disagree and the user is stuck.
 *
 * Seed: 5 jobs queued, an apply run starts (j1 claimed/filling), then the user
 * hits "Stop entire run" (src/main/index.ts stopAllApplyRows → ApplyStore.stop).
 */

const dirs: string[] = [];
afterEach(() => {
  cleanup();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const jobFixtures = ['j1', 'j2', 'j3', 'j4', 'j5'].map((id, i) => ({
  id,
  title: `Engineer ${i + 1}`,
  company: `Co ${i + 1}`,
  url: `https://ats.example/${id}/apply`,
  source: 'greenhouse'
}));

async function seedStoppedRun(): Promise<{ store: ApplyStore }> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-313-'));
  dirs.push(dir);
  const store = await ApplyStore.create(join(dir, 'apply.db'));
  for (const job of jobFixtures) store.enqueue(job);
  store.enableAutopilot();
  // "Run an apply": the first job is live when the user stops the run.
  store.casClaim('j1', 'run-1', 0);
  // "Stop entire run" main path: queued rows are excluded first, then the
  // control-plane STOP runs (src/main/index.ts stopAllApplyRows).
  store.excludePendingForStop();
  store.stop();
  return { store };
}

describe('issue #313 — stop entire run leaves queued jobs skipped/re-includable', () => {
  it('queued jobs stay queued + excluded (skipped), not terminal cancelled', async () => {
    const { store } = await seedStoppedRun();
    // The live row is cancelled (legitimate stop of the in-flight apply)…
    expect(store.getByJobId('j1')!.state).toBe('cancelled');
    // …but the 4 untouched queued jobs must remain re-includable skips.
    for (const id of ['j2', 'j3', 'j4', 'j5']) {
      const row = store.getByJobId(id)!;
      expect(row.state, `${id} should stay queued`).toBe('queued');
      expect(row.excluded, `${id} should be marked Don't apply`).toBe(1);
    }
    // Re-including returns the job to the startable queue.
    store.setExcluded('j2', false);
    expect(store.queued().map((r) => r.job_id)).toContain('j2');
    store.close();
  });

  it('Applications tab shows the #244 explainer + Re-include in the ledger (no start button)', async () => {
    const { store } = await seedStoppedRun();
    render(
      <ApplyPanel
        variant="tab"
        queue={store.list()}
        review={null}
        onRetry={() => {}}
        onToggleExcluded={() => {}}
      />
    );
    // C-Hybrid flow step 7: the panel is a read-only ledger — no start
    // button; the dead-end explainer points at re-including (ledger wording).
    expect(screen.queryByRole('button', { name: /start applying|in queue|startable/i })).toBeNull();
    expect(screen.queryByTestId('apply-start-hint')?.textContent ?? '').toMatch(
      /re-include/i
    );
    // Issue #551: excluded/cancelled rows live in "Skipped & won't apply"
    // (collapsed by default) — the failed section is EXACTLY state=failed,
    // and this stop-run scenario has none, so it renders nothing.
    fireEvent.click(screen.getByTestId('section-stopped'));
    expect(screen.getAllByRole('button', { name: /re-include/i })).toHaveLength(4);
    store.close();
  });

  it('Jobs-for-you panel agrees with the ledger: skipped rows show Don\'t apply / Re-include, cancelled row shows Won\'t apply', async () => {
    const { store } = await seedStoppedRun();
    const jobs: Job[] = jobFixtures.map((j) => ({
      ...j,
      location: 'Remote',
      description: '',
      fit: null
    }));
    render(
      <JobsModal
        open
        jobs={jobs}
        busy={false}
        queue={store.list()}
        onClose={() => {}}
        onToggleExcluded={() => {}}
      />
    );
    // No fake "Queued" chips for rows that are not queued+included.
    expect(screen.queryByText('Queued')).toBeNull();
    // The 4 skipped rows offer Re-include; the cancelled live row says so.
    expect(screen.getAllByRole('button', { name: /re-include/i })).toHaveLength(4);
    expect(screen.getByText("Won't apply")).toBeTruthy();
    expect(document.querySelector('.jobs-count')?.textContent).toBe('0 queued');
    store.close();
  });
});
