// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import RunProgressModal from '../src/renderer/RunProgressModal';
import type { RunView } from '../src/main/apply-run';
import type { ApplicationRow } from '../src/main/apply-queue';
import { deriveRunView } from '../src/main/apply-run';

/**
 * Issue #172 Part A: minimize/close while the run continues + global stop
 * ("Stop entire run") with a confirm step and a "run stopped" end state.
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

function runningView(): RunView {
  return deriveRunView([
    row({ state: 'submitted' }),
    row({ id: 2, job_id: 'j2', company: 'Mochi Health', title: 'Backend Engineer', state: 'filling' }),
    row({ id: 3, job_id: 'j3', company: 'SAIC', state: 'queued' })
  ]);
}

describe('RunProgressModal minimize (issue #172)', () => {
  it('offers a minimize button while the run is live', () => {
    render(<RunProgressModal run={runningView()} />);
    expect(screen.getByLabelText('Minimize')).toBeTruthy();
  });

  it('minimize hides the modal and shows a floating indicator with live progress; click re-opens', () => {
    const { container } = render(<RunProgressModal run={runningView()} />);
    fireEvent.click(screen.getByLabelText('Minimize'));

    // modal body is gone…
    expect(screen.queryByRole('dialog')).toBeNull();
    // …replaced by the background indicator showing live progress
    const dock = screen.getByTestId('run-dock');
    expect(dock.textContent).toContain('Applying to jobs');
    expect(dock.textContent).toContain('2 of 3');
    expect(dock.textContent).toContain('Mochi Health');

    // click re-opens the modal
    fireEvent.click(dock);
    expect(screen.getByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
    expect(screen.queryByTestId('run-dock')).toBeNull();
    expect(container.querySelector('.run-modal')).toBeTruthy();
  });

  it('no minimize control in the complete phase (close button already dismisses)', () => {
    const run = deriveRunView([row({ state: 'submitted' }), row({ id: 2, job_id: 'j2', state: 'failed', error: 'x' })]);
    render(<RunProgressModal run={run} />);
    expect(screen.queryByLabelText('Minimize')).toBeNull();
  });
});

describe('RunProgressModal global stop (issue #172)', () => {
  it('offers Stop entire run while live, hidden when complete', () => {
    const { unmount } = render(<RunProgressModal run={runningView()} />);
    expect(screen.getByRole('button', { name: 'Stop entire run' })).toBeTruthy();
    unmount();
    const done = deriveRunView([row({ state: 'submitted' })]);
    render(<RunProgressModal run={done} />);
    expect(screen.queryByRole('button', { name: 'Stop entire run' })).toBeNull();
  });

  it('requires a confirm step before calling onStopAll, and offers Cancel', () => {
    const onStopAll = vi.fn();
    render(<RunProgressModal run={runningView()} onStopAll={onStopAll} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop entire run' }));
    // confirm step appears; nothing fired yet
    expect(onStopAll).not.toHaveBeenCalled();
    expect(screen.getByText('Stop all 3 jobs?')).toBeTruthy();
    // Cancel backs out without stopping
    fireEvent.click(screen.getByRole('button', { name: 'Keep applying' }));
    expect(onStopAll).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Confirm stop' })).toBeNull();
    // second round: confirm fires
    fireEvent.click(screen.getByRole('button', { name: 'Stop entire run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm stop' }));
    expect(onStopAll).toHaveBeenCalledTimes(1);
  });

  it('shows a "Run stopped" end state with the per-job summary', () => {
    const run = deriveRunView([
      row({ state: 'submitted' }),
      row({ id: 2, job_id: 'j2', state: 'cancelled' }),
      row({ id: 3, job_id: 'j3', state: 'cancelled' })
    ]);
    const onStopAll = vi.fn();
    render(<RunProgressModal run={run} stopped onStopAll={onStopAll} />);
    expect(screen.getByRole('dialog', { name: 'Run stopped' })).toBeTruthy();
    expect(screen.getByText('1 submitted')).toBeTruthy();
    expect(screen.getByText('2 cancelled')).toBeTruthy();
    expect(screen.getByText('Run stopped')).toBeTruthy();
  });
});
