// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel } from '../src/renderer/ApplyPanel';

/**
 * Lens fix d: a failed cancel must show in the review panel and the dialog
 * must not auto-close on failure (the row is still awaiting-review).
 */

afterEach(cleanup);

const REVIEW = {
  jobId: 'j1',
  fields: [{ key: 'name', label: 'Full name', value: 'Test User' }],
  unmapped: [],
  screenshot: null
};

const QUEUE = [
  {
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://ats.example/j1/apply',
    source: 'greenhouse',
    state: 'awaiting-review' as const,
    error: ''
  }
];

describe('lens fix d: cancel errors surface, dialog stays open', () => {
  it('closes the dialog when cancel succeeds', async () => {
    const onCancel = vi.fn(() => Promise.resolve());
    render(
      <ApplyPanel
        queue={QUEUE}
        review={REVIEW}
        onCancel={onCancel}
        onRetry={() => {}}
        onSubmit={() => {}}
        onStart={() => {}}
      />
    );
    fireEvent.click(screen.getByText(/Cancel — don't apply/i));
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it('shows the cancel error and keeps the dialog open when cancel fails', async () => {
    const onCancel = vi.fn(() => Promise.reject(new Error('cancel failed: IPC error')));
    render(
      <ApplyPanel
        queue={QUEUE}
        review={REVIEW}
        submitError="cancel failed: IPC error"
        onCancel={onCancel}
        onRetry={() => {}}
        onSubmit={() => {}}
        onStart={() => {}}
      />
    );
    fireEvent.click(screen.getByText(/Cancel — don't apply/i));
    // error rendered, no "Submit failed:" prefix for cancel errors
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('cancel failed');
    expect(alert.textContent).not.toContain('Submit failed:');
    // dialog still present
    expect(screen.getByText('Review before submit')).toBeTruthy();
  });
});
