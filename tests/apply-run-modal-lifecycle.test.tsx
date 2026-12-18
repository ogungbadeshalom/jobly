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
});
