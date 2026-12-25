// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * Issue #436 (e2e-qa r17, HIGH): the review gate's "Submit application" click
 * silently no-oped — no IPC, no log, no state change — whenever ANY unmapped
 * question was left unanswered. On Ashby forms the unmapped list carried radio
 * screening questions that a text input cannot meaningfully answer, so the
 * button was permanently disabled and the user concluded the app was frozen;
 * only the apply:submit IPC seam engaged the agent.
 *
 * Contract under test: the click engages the agent EXACTLY like the seam —
 * it always issues onSubmit (which calls apply:submit) while not already
 * submitting — and a failed submit ({ok:false,error}) is surfaced in the
 * panel, never swallowed.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  {
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://jobs.ashbyhq.com/acme/x/application',
    source: 'ashby',
    state: 'awaiting-review',
    error: ''
  }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [{ key: 'name', label: 'Full Name', value: 'Ada' }],
  unmapped: [
    { id: 'essay-1', label: 'What makes you a good fit?' },
    { id: 'radio-1', label: 'Do you have the legal right to work?', options: ['Yes', 'No'] }
  ],
  screenshot: null
};

describe('issue #436 — the review Submit click engages the agent like the seam', () => {
  it('clicking Submit with unanswered unmapped questions still issues onSubmit', () => {
    const onSubmit = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={onSubmit} onLearn={() => {}} />);
    const submit = screen.getByText('Submit application') as HTMLButtonElement;
    // the old gate left this permanently disabled → silent no-op
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith('j1', {});
  });

  it('typed answers still ride along when the user answers some questions', () => {
    const onSubmit = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={onSubmit} onLearn={() => {}} />);
    fireEvent.change(screen.getAllByPlaceholderText('Your answer…')[0], {
      target: { value: 'I build reliable pipelines.' }
    });
    fireEvent.click(screen.getByText('Submit application'));
    expect(onSubmit).toHaveBeenCalledWith('j1', { 'essay-1': 'I build reliable pipelines.' });
  });

  it('the double-submit race guard stays: disabled while submitting', () => {
    const onSubmit = vi.fn();
    render(
      <ApplyPanel queue={QUEUE} review={REVIEW} submitting={true} onSubmit={onSubmit} onLearn={() => {}} />
    );
    const btn = screen.getByText('Submitting…') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('a failed submit result ({ok:false,error}) is surfaced in the panel, not swallowed', () => {
    render(
      <ApplyPanel
        queue={QUEUE}
        review={REVIEW}
        submitError="needs-human: fields essay-1 still failed after one retry"
        onSubmit={() => {}}
        onLearn={() => {}}
      />
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Submit failed:');
    expect(alert.textContent).toContain('needs-human');
  });
});
