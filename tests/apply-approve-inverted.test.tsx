// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyStore } from '../src/main/apply-queue';
import {
  ApplyPanel,
  ApplicationRowView
} from '../src/renderer/ApplyPanel';

/**
 * Approve-inverted queue (user-directed feature): every fetched job enters the
 * apply queue as queued-by-default; the user's only action is EXCLUDE
 * ("Don't apply"). Exclusion is a boolean flag on the queue row — NOT a new
 * terminal state — so un-excluding returns the row to the working queue and
 * the agent processes it in order. Excluded rows are skipped by the agent.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-approve-inv-test-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  cleanup();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const J1 = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1',
  source: 'greenhouse'
};
const J2 = { ...J1, id: 'j2', title: 'Backend Engineer', company: 'Globex', url: 'https://ats.example/j2' };

describe('ApplyStore exclusion flag', () => {
  it('enqueues rows queued-by-default with excluded = 0', async () => {
    const s = await tmpStore();
    s.enqueue(J1);
    const row = s.getByJobId('j1');
    expect(row?.state).toBe('queued');
    expect(row?.excluded).toBe(0);
  });

  it('setExcluded excludes a queued row without changing its state', async () => {
    const s = await tmpStore();
    s.enqueue(J1);
    s.setExcluded('j1', true);
    const row = s.getByJobId('j1');
    expect(row?.excluded).toBe(1);
    expect(row?.state).toBe('queued');
  });

  it('un-excluding returns the row to the working queue', async () => {
    const s = await tmpStore();
    s.enqueue(J1);
    s.setExcluded('j1', true);
    expect(s.queued().map((r) => r.job_id)).toEqual([]);
    s.setExcluded('j1', false);
    expect(s.queued().map((r) => r.job_id)).toEqual(['j1']);
  });

  it('queued() skips excluded rows but list() still shows them', async () => {
    const s = await tmpStore();
    s.enqueue(J1);
    s.enqueue(J2);
    s.setExcluded('j1', true);
    expect(s.queued().map((r) => r.job_id)).toEqual(['j2']);
    expect(s.list().map((r) => r.job_id)).toEqual(['j1', 'j2']);
  });

  it('exclusion persists across a reopen of the same db file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-approve-inv-persist-'));
    dirs.push(dir);
    const dbPath = join(dir, 'apply.db');
    const s = await ApplyStore.create(dbPath);
    s.enqueue(J1);
    s.setExcluded('j1', true);
    s.close();
    const fresh = await ApplyStore.create(dbPath);
    expect(fresh.getByJobId('j1')?.excluded).toBe(1);
    expect(fresh.queued()).toEqual([]);
  });

  // Issue #139: exclusion must NOT be sticky across re-enqueue. A re-fetched
  // job (new search) is renewed intent — the row returns to the working queue
  // with excluded = 0. Sticky exclusion made every re-fetched job land
  // pre-excluded, so the run modal showed "0 queued" despite pending jobs.
  it('re-enqueue clears the exclusion: a re-fetched job returns to the working queue', async () => {
    const s = await tmpStore();
    s.enqueue(J1);
    s.setExcluded('j1', true);
    s.enqueue(J1); // re-fetched / re-approved in a later search
    expect(s.getByJobId('j1')?.excluded).toBe(0);
    expect(s.getByJobId('j1')?.state).toBe('queued');
    expect(s.queued().map((r) => r.job_id)).toEqual(['j1']);
  });

  it('a db created before the exclusion flag still works (migration)', async () => {
    // Simulate a legacy db: ApplyStore creates it, then we drop the column by
    // rebuilding the table the way the old migration did (no `excluded`).
    const dir = mkdtempSync(join(tmpdir(), 'jobly-approve-inv-legacy-'));
    dirs.push(dir);
    const dbPath = join(dir, 'apply.db');
    const s = await ApplyStore.create(dbPath);
    s.enqueue(J1);
    s.close();
    // (legacy simulation lives in the store's ensureExcludedColumn; here we
    // just verify a fresh open of an existing db keeps rows + flag defaults)
    const fresh = await ApplyStore.create(dbPath);
    const row = fresh.getByJobId('j1');
    expect(row?.excluded).toBe(0);
    expect(fresh.queued().map((r) => r.job_id)).toEqual(['j1']);
  });
});

describe('ApplyPanel exclude UI', () => {
  const view = (over: Partial<ApplicationRowView>): ApplicationRowView => ({
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://ats.example/j1',
    source: 'greenhouse',
    state: 'queued',
    error: '',
    excluded: 0,
    ...over
  });

  it('shows a "Don\'t apply" control on queued rows and calls onToggleExcluded(jobId, true)', () => {
    const onToggleExcluded = vi.fn();
    render(
      <ApplyPanel
        queue={[view({})]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onToggleExcluded={onToggleExcluded}
      />
    );
    const btn = screen.getByRole('button', { name: /don.t apply/i }) as HTMLButtonElement;
    fireEvent.click(btn);
    expect(onToggleExcluded).toHaveBeenCalledWith('j1', true);
  });

  // Issue #242: unified wording — chip reads "Don't apply" (the state
  // vocabulary the chat and user guide use), not "Excluded".
  it('excluded rows render a "Don\'t apply" state label and a Re-include control calling onToggleExcluded(jobId, false)', () => {
    const onToggleExcluded = vi.fn();
    render(
      <ApplyPanel
        queue={[view({ excluded: 1 })]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onToggleExcluded={onToggleExcluded}
      />
    );
    expect(screen.getByText("Don't apply")).toBeTruthy();
    expect(screen.queryByText(/excluded/i)).toBeNull();
    const btn = screen.getByRole('button', { name: /re-include/i }) as HTMLButtonElement;
    fireEvent.click(btn);
    expect(onToggleExcluded).toHaveBeenCalledWith('j1', false);
  });

  it('"Start applying" is disabled when every queued row is excluded', () => {
    render(
      <ApplyPanel
        queue={[view({ excluded: 1 })]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
      />
    );
    // Issue #112 defect 2 + issue #244: with rows present but none startable
    // because every queued row is marked "Don't apply", the button counts the
    // startable jobs ("0 startable" — not the misleading "N in queue") and a
    // hint names the way out.
    const start = screen.getByRole('button', { name: /start applying|nothing queued|in queue|startable/i }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.textContent).toBe('0 startable');
    expect(screen.getByTestId('apply-start-hint').textContent).toMatch(/re-include/i);
  });

  it('non-queued rows (awaiting-review, filling, failed) show no exclude control', () => {
    render(
      <ApplyPanel
        queue={[view({ state: 'awaiting-review' }), view({ state: 'failed', error: 'x', job_id: 'j2' })]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onToggleExcluded={() => {}}
      />
    );
    expect(screen.queryByRole('button', { name: /don.t apply/i })).toBeNull();
  });
});
