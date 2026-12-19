// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import RunProgressModal from '../src/renderer/RunProgressModal';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as helpers from './app-test-helpers';

/**
 * Issue #172 — run modal lifecycle:
 *
 * 1. Run starts → modal opens (already covered by #102 tests).
 * 2. User minimizes at any point → modal hides, run continues, a floating
 *    indicator shows live progress and re-opens the modal on click.
 * 3. Per-job stop → cancels that job, queue advances (existing behavior).
 * 4. Global stop → confirm step → all jobs cancelled → "Run stopped" end
 *    state with per-job summary.
 * 5. Natural completion → final summary (existing).
 * 6. App restart mid-run → recovery sweeps stale rows (existing) and the
 *    modal re-opens if the run was live.
 */

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

const RUNNING = [
  {
    job_id: 'j2', title: 'Backend Engineer', company: 'Mochi Health',
    url: 'https://x/2', source: 'ashby', state: 'filling', error: '', excluded: 0, interview_preview: ''
  },
  {
    job_id: 'j3', title: 'Frontend Engineer', company: 'SAIC',
    url: 'https://x/3', source: 'icims', state: 'queued', error: '', excluded: 0, interview_preview: ''
  }
];

/** What the fake getApplyQueue returns after the cancel-all IPC: the filling
 * row cancelled by the agent, the queued row excluded (out of the run view). */
const CANCELLED = [
  { ...RUNNING[0], state: 'cancelled' },
  { ...RUNNING[1], state: 'queued', excluded: 1 }
];

describe('Part A1: minimize + floating indicator (issue #172)', () => {
  async function mountWithRun() {
    const queueListeners: ((rows: unknown) => void)[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: (rows: unknown) => void) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    // Let the mount effect's getApplyQueue() settle before firing events —
    // otherwise the late [] response overwrites the queue (same as #102 test).
    await screen.findByTestId('empty-headline');
    return {
      fire: (rows: unknown) => { for (const fn of queueListeners) fn(rows); }
    };
  }

  it('minimize hides the modal but the run keeps its state; the indicator shows live progress and re-opens on click', async () => {
    const { fire } = await mountWithRun();
    fire(RUNNING);
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /minimize/i }));
    // Modal gone from the a11y tree…
    expect(screen.queryByRole('dialog', { name: 'Applying to jobs' })).toBeNull();
    // …but the floating indicator shows live progress.
    const indicator = screen.getByTestId('run-indicator');
    expect(indicator.textContent).toContain('Mochi Health');
    expect(indicator.textContent).toContain('1 of 2');

    // A later queue broadcast still updates the minimized indicator (run continues).
    fire(RUNNING.map((r) => (r.job_id === 'j2' ? { ...r, state: 'submitted' } : { ...r, state: 'filling' })));
    await waitFor(() => expect(screen.getByTestId('run-indicator').textContent).toContain('2 of 2'));

    // Click re-opens the modal; state persisted across close/open.
    fireEvent.click(screen.getByTestId('run-indicator'));
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
    expect(screen.getByTestId('run-current').textContent).toContain('SAIC');
  });

  it('the indicator is a real floating element (CSS) and disappears when the run is gone', async () => {
    const { fire } = await mountWithRun();
    fire(RUNNING);
    await screen.findByRole('dialog', { name: 'Applying to jobs' });
    fireEvent.click(screen.getByRole('button', { name: /minimize/i }));
    expect(css).toMatch(/\.run-indicator\s*{[^}]*position:\s*fixed/);
    // Run ends → indicator goes away (complete modal shows instead).
    fire(RUNNING.map((r) => ({ ...r, state: 'cancelled' })));
    await waitFor(() => expect(screen.queryByTestId('run-indicator')).toBeNull());
  });
});

describe('Part A2: global stop (issue #172)', () => {
  async function mountWithRun() {
    const queueListeners: ((rows: unknown) => void)[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: (rows: unknown) => void) => {
        queueListeners.push(fn);
        return () => {};
      },
      getApplyQueue: () => Promise.resolve(CANCELLED)
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    return { fire: (rows: unknown) => { for (const fn of queueListeners) fn(rows); } };
  }

  it('Stop entire run asks for confirmation, then cancels everything and shows the stopped end state', async () => {
    const { fire } = await mountWithRun();
    fire(RUNNING);
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();

    // No confirm initially — first click only reveals it (destructive action).
    fireEvent.click(screen.getByRole('button', { name: /stop entire run/i }));
    const confirm = await screen.findByRole('button', { name: /confirm: stop everything/i });
    // Confirm click → cancel-all IPC → the refreshed queue has the current
    // row cancelled and queued rows excluded (out of the run) → "Run stopped"
    // end state.
    fireEvent.click(confirm);
    expect(await screen.findByText('Run stopped')).toBeTruthy();
    // Per-job summary of the stopped run (scope to the modal: the always-mounted
    // Applications tab also has a live region).
    const summary = within(screen.getByRole('dialog', { name: 'Run stopped' })).getByRole('status');
    expect(summary.textContent).toContain('1 cancelled');
  });

  it('dismiss or cancel-confirmation does not stop the run by itself', async () => {
    const { fire } = await mountWithRun();
    fire(RUNNING);
    await screen.findByRole('dialog', { name: 'Applying to jobs' });
    fireEvent.click(screen.getByRole('button', { name: /stop entire run/i }));
    // Reveal-confirm path armed but NOT clicked → modal still live, no end state.
    expect(screen.queryByText('Run stopped')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^keep running$/i }));
    expect(screen.queryByRole('button', { name: /confirm: stop everything/i })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
  });
});

describe('Part B: full lifecycle stages documented and wired (issue #172)', () => {
  it('lifecycle: start → minimize → per-job stop → resume view → global stop → end states all reachable', async () => {
    const queueListeners: ((rows: unknown) => void)[] = [];
    const cancelListeners: ((jobId: string) => void)[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: (rows: unknown) => void) => {
        queueListeners.push(fn);
        return () => {};
      },
      // The confirm-click's stopEntireRun refresh reads getApplyQueue; without
      // this stub it resolves [] and empties the queue after the broadcast
      // below (race exposed by the run-report card). Mirror A2: the cancel-all
      // refresh returns the cancelled/excluded rows.
      getApplyQueue: () => Promise.resolve(CANCELLED)
    });
    render(helpers.renderApp());
    // Settle the mount effect's getApplyQueue() before firing (race, as #102).
    await screen.findByTestId('empty-headline');
    const fire = (rows: unknown) => { for (const fn of queueListeners) fn(rows); };

    // 1. start → modal opens with stages.
    fire(RUNNING);
    const dlg = await screen.findByRole('dialog', { name: 'Applying to jobs' });
    expect(screen.getByTestId('run-current').textContent).toContain('opening');

    // 2. minimize → indicator.
    fireEvent.click(screen.getByRole('button', { name: /minimize/i }));
    expect(screen.getByTestId('run-indicator')).toBeTruthy();
    fireEvent.click(screen.getByTestId('run-indicator'));

    // 3. per-job stop → row cancels, queue advances.
    fireEvent.click(screen.getByRole('button', { name: 'Stop applying to this job' }));
    expect(helpers.__lastApiCall('cancelApplication:j2')).toBeTruthy();

    // 4. global stop → confirm → stopped end state. The cancel-all semantics:
    //    filling row cancelled, queued row excluded (out of the run view).
    //    Click stop while the run is still live, then the IPC's queue refresh
    //    lands (fire), then confirm.
    fireEvent.click(screen.getByRole('button', { name: /stop entire run/i }));
    fire([
      { ...RUNNING[0], state: 'cancelled' },
      { ...RUNNING[1], state: 'queued', excluded: 1 }
    ]);
    fireEvent.click(screen.getByRole('button', { name: /confirm: stop everything/i }));
    void dlg;
    expect(await screen.findByText('Run stopped')).toBeTruthy();

    // 6. restart-mid-run recovery: the run modal re-opens when a live run is
    //    broadcast (same path as #102 — state lives in the queue, not the modal).
    fire(RUNNING);
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
  });
});

describe('RunProgressModal global stop (unit)', () => {
  it('modal renders the minimize and stop-entire-run controls while running', () => {
    const run = {
      phase: 'running' as const,
      current: { jobId: 'j2', title: 'Backend Engineer', company: 'Mochi Health', stage: 'filling' as const, position: 1, total: 2 },
      items: [
        { jobId: 'j2', title: 'Backend Engineer', company: 'Mochi Health', state: 'filling' as const, error: '' },
        { jobId: 'j3', title: 'Frontend Engineer', company: 'SAIC', state: 'queued' as const, error: '' }
      ],
      summary: null
    };
    const onMinimize = vi.fn();
    const onStopAll = vi.fn();
    render(<RunProgressModal run={run} onMinimize={onMinimize} onStopAll={onStopAll} />);
    fireEvent.click(screen.getByRole('button', { name: /minimize/i }));
    // First click only arms the confirm step (destructive action).
    fireEvent.click(screen.getByRole('button', { name: /stop entire run/i }));
    expect(onStopAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm: stop everything/i }));
    expect(onMinimize).toHaveBeenCalled();
    expect(onStopAll).toHaveBeenCalled();
  });
});
