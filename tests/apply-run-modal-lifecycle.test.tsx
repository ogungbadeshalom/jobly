// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';

/**
 * Issue #102 acceptance: during an application run the chat shows ZERO
 * "Opening application at X…" lines; the run progress modal shows the live
 * process instead. Modal visibility is tied to the run lifecycle via the
 * `apply:queue` broadcast.
 */

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

const ROWS = [
  {
    job_id: 'j2',
    title: 'Backend Engineer',
    company: 'Mochi Health',
    url: 'https://x/2',
    source: 'ashby',
    state: 'filling',
    error: '',
    excluded: 0
  },
  {
    job_id: 'j3',
    title: 'Frontend Engineer',
    company: 'SAIC',
    url: 'https://x/3',
    source: 'icims',
    state: 'queued',
    error: '',
    excluded: 0
  }
];

describe('run progress modal lifecycle (issue #102)', () => {
  it('opens the modal on a filling transition and chat receives no apply lines', async () => {
    const statusListeners: Listener[] = [];
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      onChatStatus: (fn: Listener) => {
        statusListeners.push(fn);
        return () => {};
      },
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    const { container } = render(helpers.renderApp());
    // Let the mount effect's getApplyQueue() settle before firing events —
    // otherwise the late [] response overwrites the queue.
    await screen.findByTestId('empty-headline');
    // The main process narrates the run ONLY via the queue broadcast (the
    // modal's data source). Simulate the run:
    for (const fn of queueListeners) fn(ROWS);

    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
    expect(screen.getByTestId('run-current').textContent).toContain('Mochi Health');
    expect(screen.getByTestId('run-current').textContent).toContain('1 of 2');

    // Chat shows no apply narration — the run lives in the modal only.
    expect(container.textContent).not.toContain('Opening application at');
  });

  it('shows the end state when every row is terminal, dismissible', async () => {
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    for (const fn of queueListeners) {
      fn(ROWS.map((r) => ({ ...r, state: r.job_id === 'j2' ? 'submitted' : 'failed', error: 'timeout' })));
    }
    expect(await screen.findByRole('dialog', { name: 'Application run complete' })).toBeTruthy();
    expect(screen.getByText('1 submitted')).toBeTruthy();
    expect(screen.getByText('1 failed')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Close'));
    // dismissed: the dialog goes away
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Issue #172 Part A(1): minimize keeps the run live in the background; the
  // floating indicator shows progress and re-opens the modal on click.
  it('minimize hides the modal, the indicator tracks the live queue, re-open restores it', async () => {
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    for (const fn of queueListeners) fn(ROWS);
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Minimize'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('run-dock').textContent).toContain('1 of 2');

    // run advances in the background — the indicator updates live
    for (const fn of queueListeners) {
      fn(ROWS.map((r) => (r.job_id === 'j2' ? { ...r, state: 'submitted' } : { ...r, job_id: 'j3', state: 'filling', company: 'SAIC' })));
    }
    expect((await screen.findByTestId('run-dock')).textContent).toContain('2 of 2');

    fireEvent.click(screen.getByTestId('run-dock'));
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
    expect(screen.queryByTestId('run-dock')).toBeNull();
  });

  // Issue #172 Part A(2): global stop with confirm — cancels current + queued,
  // modal flips to the "Run stopped" end state.
  it('global stop confirms, cancels everything, and shows the run-stopped end state', async () => {
    const queueListeners: Listener[] = [];
    const stopAll = vi.fn(async () => ({ ok: true }));
    // The fake store tracks rows like the real db: getApplyQueue (called after
    // the stop IPC and on every broadcast) reads the latest snapshot.
    let rows: Record<string, unknown>[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      },
      stopRun: stopAll,
      getApplyQueue: () => Promise.resolve(rows)
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    rows = ROWS as unknown as Record<string, unknown>[];
    for (const fn of queueListeners) fn(ROWS);
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Stop entire run' }));
    expect(stopAll).not.toHaveBeenCalled(); // confirm step first
    fireEvent.click(screen.getByRole('button', { name: 'Confirm stop' }));
    expect(stopAll).toHaveBeenCalledTimes(1);

    // the main process broadcast now has every row terminal — modal end state
    rows = ROWS.map((r) => ({ ...r, state: 'cancelled' })) as unknown as Record<string, unknown>[];
    for (const fn of queueListeners) {
      fn(rows);
    }
    expect(await screen.findByRole('dialog', { name: 'Run stopped' })).toBeTruthy();
    expect(screen.getByText('2 cancelled')).toBeTruthy();
  });
});
