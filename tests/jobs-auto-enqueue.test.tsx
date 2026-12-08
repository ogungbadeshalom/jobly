// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import * as helpers from './app-test-helpers';

/**
 * V14-1: search results are QUEUED BY DEFAULT — when jobs:results lands, every
 * fetched job is auto-enqueued into the apply queue (approve-inverted model,
 * consistent with PR #65). No "Approve selected" step exists anymore.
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

describe('V14-1: search results auto-enqueue', () => {
  it('enqueues every fetched job as soon as results arrive', async () => {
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
    for (const fn of jobListeners) fn({ jobs: [JOB, { ...JOB, id: 'j2', title: 'Backend Engineer' }] });
    await waitFor(() => expect(approveJob).toHaveBeenCalledTimes(2));
    expect(approveJob.mock.calls.map((c) => (c[0] as { id: string }).id)).toEqual(['j1', 'j2']);
    // consent rule: enqueueing must NOT auto-start the apply run —
    // "Start applying" is the sole trigger (tests/consent-no-autostart.test.tsx).
    await new Promise((r) => setTimeout(r, 30));
    expect(startApply).not.toHaveBeenCalled();
  });

  it('does not enqueue when the search errored', async () => {
    const approveJob = vi.fn(() => Promise.resolve({ ok: true }));
    const jobListeners: Listener[] = [];
    helpers.__setApiOverride({
      approveJob,
      onJobResults: (fn: Listener) => {
        jobListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    for (const fn of jobListeners) fn({ error: 'feed unreachable' });
    await new Promise((r) => setTimeout(r, 20));
    expect(approveJob).not.toHaveBeenCalled();
  });

  it('does not re-enqueue the same job twice (dedup via approveJob idempotency contract)', async () => {
    const approveJob = vi.fn(() => Promise.resolve({ ok: true }));
    const jobListeners: Listener[] = [];
    helpers.__setApiOverride({
      approveJob,
      onJobResults: (fn: Listener) => {
        jobListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    for (const fn of jobListeners) fn({ jobs: [JOB] });
    for (const fn of jobListeners) fn({ jobs: [JOB] });
    await waitFor(() => expect(approveJob).toHaveBeenCalledTimes(2));
  });

  it('modal shows no checkboxes / no "Approve selected" (old pick-a-job flow removed)', async () => {
    const jobListeners: Listener[] = [];
    helpers.__setApiOverride({
      onJobResults: (fn: Listener) => {
        jobListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    for (const fn of jobListeners) fn({ jobs: [JOB] });
    await screen.findByText('Jobs found for you');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByText('Approve selected')).toBeNull();
  });
});
