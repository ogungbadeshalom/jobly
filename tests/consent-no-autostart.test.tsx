// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as helpers from './app-test-helpers';

/**
 * Consent (critical user directive): a job search may auto-ENQUEUE results,
 * but it must NEVER auto-START applying. C-Hybrid flow step 2: the run starts
 * from an explicit chat command — the renderer has NO start control at all
 * (the panel is a read-only ledger, flow step 7).
 */

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  location: 'Remote',
  url: 'https://x/j1',
  source: 'greenhouse',
  description: 'TS.',
  fit: { score: 82, matchedKeywords: ['typescript'], reasons: [] }
};

const QUEUE_ROWS = [
  { job_id: 'j1', title: 'Senior Software Engineer', company: 'Acme', url: 'https://x/j1', source: 'greenhouse', state: 'queued', error: '', excluded: 0 }
];

describe('consent: search never auto-starts applying', () => {
  it('enqueues results without calling startApply', async () => {
    const approveJob = vi.fn(() => Promise.resolve({ ok: true }));
    const startApply = vi.fn(() => Promise.resolve({ ok: true, started: false }));
    const jobListeners: Listener[] = [];
    helpers.__setApiOverride({
      approveJob,
      startApply,
      onJobResults: (fn: Listener) => {
        jobListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    for (const fn of jobListeners) fn({ jobs: [JOB, { ...JOB, id: 'j2' }] });
    await waitFor(() => expect(approveJob).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 30));
    expect(startApply).not.toHaveBeenCalled();
  });

  it('apply panel does not auto-open into a filling/running state on enqueue', async () => {
    const jobListeners: Listener[] = [];
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      onJobResults: (fn: Listener) => {
        jobListeners.push(fn);
        return () => {};
      },
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    for (const fn of jobListeners) fn({ jobs: [JOB] });
    // enqueue broadcasts queue rows — still no panel auto-open
    for (const fn of queueListeners) fn(QUEUE_ROWS);
    await screen.findByText('Jobs found for you');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('button', { name: /start applying/i })).toBeNull();
  });

  it('enqueueing never calls startApply from the renderer — runs start from chat only (flow step 2)', async () => {
    const startApply = vi.fn(() => Promise.resolve({ ok: true, started: true }));
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      startApply,
      getApplyQueue: () => Promise.resolve(QUEUE_ROWS),
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    for (const fn of queueListeners) fn(QUEUE_ROWS);
    // Applications tab is hidden on start — select it like the user would
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    await screen.findByTestId('applications-view');
    // The panel is a read-only ledger (flow step 7): there is no start button
    // anywhere in the UI for the user to press, and nothing in the app calls
    // startApply on its own.
    expect(screen.queryByRole('button', { name: /start applying/i })).toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(startApply).not.toHaveBeenCalled();
  });
});
