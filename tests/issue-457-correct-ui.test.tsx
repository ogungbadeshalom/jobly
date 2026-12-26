// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * Issue #457 — the UI seam: submitted rows get a "Correct record…" control
 * that asks for confirmation + a reason before correcting the record. The
 * false-positive `submitted` row must be correctable from the Applications
 * tab like every other terminal row.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  {
    job_id: 'j1',
    title: 'Backend Engineer',
    company: 'Joko',
    url: 'https://jobs.ashbyhq.com/joko/j1/application',
    source: 'ashby',
    state: 'submitted',
    error: ''
  }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [],
  unmapped: [],
  screenshot: null
};

describe('issue #457 — the Correct record control on submitted rows', () => {
  it('submitted rows show the Correct record control', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} onCorrect={() => ({ ok: true })} />);
    expect(screen.getByTestId('correct-j1')).toBeTruthy();
  });

  it('confirming asks for a reason and calls onCorrect with it', () => {
    const onCorrect = vi.fn(() => ({ ok: true }));
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} onCorrect={onCorrect} />);
    fireEvent.click(screen.getByTestId('correct-j1'));
    // The reason input appears; confirm is disabled without a reason.
    const reason = screen.getByTestId('correct-reason-j1') as HTMLInputElement;
    expect((screen.getByTestId('correct-confirm-j1') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(reason, { target: { value: 'r20 false positive — the form never posted' } });
    expect((screen.getByTestId('correct-confirm-j1') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('correct-confirm-j1'));
    expect(onCorrect).toHaveBeenCalledWith('j1', 'r20 false positive — the form never posted');
  });

  it('a failed correction keeps the strip open and shows the error', async () => {
    const onCorrect = vi.fn(async () => ({ ok: false, error: 'only submitted rows can be corrected' }));
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} onCorrect={onCorrect} />);
    fireEvent.click(screen.getByTestId('correct-j1'));
    fireEvent.change(screen.getByTestId('correct-reason-j1'), { target: { value: 'reason' } });
    fireEvent.click(screen.getByTestId('correct-confirm-j1'));
    // The async correction resolves; the error renders and the strip stays
    // open for a retry.
    expect(await screen.findByTestId('correct-error-j1')).toBeTruthy();
    expect(screen.getByTestId('correct-error-j1').textContent).toContain('only submitted rows');
    expect(screen.getByTestId('correct-reason-j1')).toBeTruthy();
  });
});
