// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import RunProgressModal from '../src/renderer/RunProgressModal';
import type { RunView } from '../src/main/apply-run';
import type { ApplicationRow } from '../src/main/apply-queue';
import { deriveRunView } from '../src/main/apply-run';

/**
 * Issue #102: the run progress modal — live process, queue overview, cancel
 * control, end state. All modal state derives from the same pure run view the
 * main process data feeds.
 */

afterEach(cleanup);

function row(over: Partial<ApplicationRow>): ApplicationRow {
  return {
    id: 1,
    job_id: 'j1',
    title: 'Engineer',
    company: 'Acme',
    url: 'https://x/1',
    source: 'greenhouse',
    state: 'queued',
    error: '',
    excluded: 0,
    interview_preview: '',
    created_at: '',
    updated_at: '',
    ...over
  };
}

describe('RunProgressModal', () => {
  it('renders nothing while the run is idle', () => {
    const run = deriveRunView([]);
    const { container } = render(<RunProgressModal run={run} />);
    expect(container.textContent).toBe('');
  });

  it('shows current company/job, stage and n-of-m progress while running', () => {
    const run: RunView = deriveRunView([
      row({ state: 'submitted' }),
      row({ id: 2, job_id: 'j2', company: 'Mochi Health', title: 'Backend Engineer', state: 'filling' }),
      row({ id: 3, job_id: 'j3', company: 'SAIC', state: 'queued' })
    ]);
    render(<RunProgressModal run={run} />);
    expect(screen.getByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
    expect(screen.getByTestId('run-current').textContent).toContain('Mochi Health');
    expect(screen.getByTestId('run-current').textContent).toContain('Backend Engineer');
    expect(screen.getByTestId('run-current').textContent).toContain('2 of 3');
    // stage strip present
    expect(screen.getByTestId('run-current').textContent).toContain('opening');
    expect(screen.getByTestId('run-current').textContent).toContain('filling');
    expect(screen.getByTestId('run-current').textContent).toContain('review');
  });

  it('offers a cancel control for the running item', () => {
    const run: RunView = deriveRunView([
      row({ id: 2, job_id: 'j2', company: 'Mochi Health', state: 'filling' })
    ]);
    const onCancel = vi.fn();
    render(<RunProgressModal run={run} onCancel={onCancel} />);
    fireEvent.click(screen.getByText('Stop applying to this job'));
    expect(onCancel).toHaveBeenCalledWith('j2');
  });

  it('keeps the modal open in the review stage but drops the cancel control', () => {
    const run: RunView = deriveRunView([
      row({ id: 2, job_id: 'j2', company: 'Mochi Health', state: 'awaiting-review' })
    ]);
    render(<RunProgressModal run={run} />);
    expect(screen.getByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
    expect(screen.queryByText('Stop applying to this job')).toBeNull();
  });

  it('shows per-item statuses in the queue overview', () => {
    const run: RunView = deriveRunView([
      row({ state: 'submitted' }),
      row({ id: 2, job_id: 'j2', company: 'Mochi Health', state: 'filling' }),
      row({ id: 3, job_id: 'j3', company: 'SAIC', state: 'queued' })
    ]);
    render(<RunProgressModal run={run} />);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Submitted');
    expect(text).toContain('Running');
    expect(text).toContain('Queued');
  });

  it('surfaces failures per item with the typed reason label (Actify taxonomy)', () => {
    const run: RunView = deriveRunView([
      row({ id: 2, job_id: 'j2', company: 'Mochi Health', state: 'failed', error: 'navigation timed out' })
    ]);
    render(<RunProgressModal run={run} />);
    // Raw error strings never reach the user — only the typed label does.
    expect(document.body.textContent).toContain('Page timed out');
    expect(document.body.textContent).not.toContain('navigation timed out');
  });

  it('shows a clear end state with summary and dismisses on close', () => {
    const run: RunView = deriveRunView([
      row({ state: 'submitted' }),
      row({ id: 2, job_id: 'j2', company: 'Mochi Health', state: 'failed', error: 'timeout' })
    ]);
    const onDismiss = vi.fn();
    render(<RunProgressModal run={run} onDismiss={onDismiss} />);
    expect(screen.getByRole('dialog', { name: 'Application run complete' })).toBeTruthy();
    expect(screen.getByText('1 submitted')).toBeTruthy();
    expect(screen.getByText('1 failed')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Close'));
    expect(onDismiss).toHaveBeenCalled();
  });
});
