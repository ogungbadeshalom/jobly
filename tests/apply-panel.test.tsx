import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * Slice #5 UI: queue states + review-before-submit panel + learned-answer
 * prompts (issue #17 scope item 6). Same jsdom pattern as jobs-modal.test.tsx.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  { job_id: 'j1', title: 'Senior Software Engineer', company: 'Acme', url: 'https://ats.example/j1', source: 'greenhouse', state: 'awaiting-review', error: '' },
  { job_id: 'j2', title: 'Backend Engineer', company: 'Globex', url: 'https://ats.example/j2', source: 'greenhouse', state: 'queued', error: '' }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [
    { key: 'first_name', label: 'First Name', value: 'Ada' },
    { key: 'email', label: 'Email Address', value: 'ada@example.com' }
  ],
  unmapped: [{ id: 'q1', label: 'Why do you want to work at Acme?' }],
  screenshot: null
};

describe('ApplyPanel', () => {
  it('issue #157: shows memory-derived company context in the review panel when present', () => {
    render(
      <ApplyPanel
        queue={QUEUE}
        review={{ ...REVIEW, companyContext: 'User applied to Acme (SWE) — rejected' }}
        onSubmit={() => {}}
        onLearn={() => {}}
      />
    );
    expect(screen.getByTestId('company-context').textContent).toContain('rejected');
  });

  it('issue #157: hides the company-context line when memory has nothing stored', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.queryByTestId('company-context')).toBeNull();
  });

  it('issue #431: the review gate names the form target (page title + URL) so a wrong-form fill is obvious', () => {
    render(
      <ApplyPanel
        queue={QUEUE}
        review={{
          ...REVIEW,
          formTarget: {
            url: 'https://www.arbeitnow.fr/jobs/companies/joko/software-engineer-full-stack-paris-137454',
            title: 'Joko — Software Engineer, Full-Stack | Arbeitnow'
          }
        }}
        onSubmit={() => {}}
        onLearn={() => {}}
      />
    );
    const target = screen.getByTestId('form-target').textContent ?? '';
    expect(target).toContain('Joko — Software Engineer, Full-Stack | Arbeitnow');
    expect(target).toContain('arbeitnow.fr');
  });

  it('issue #431: no form-target line when the payload carries none (older payloads)', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.queryByTestId('form-target')).toBeNull();
  });

  it('renders queue rows with their states', () => {
    render(<ApplyPanel queue={QUEUE} review={null} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.getByText('Senior Software Engineer')).toBeTruthy();
    expect(screen.getByText('Awaiting your review')).toBeTruthy();
    expect(screen.getByText('Queued')).toBeTruthy();
  });

  it('renders nothing when queue is empty and nothing is in review', () => {
    // Issue #148: the remembered-answers surface moved to Settings; with no
    // queue and no review the ApplyPanel renders nothing at all.
    const { container } = render(<ApplyPanel queue={[]} review={null} onSubmit={() => {}} onLearn={() => {}} />);
    expect(container.firstChild).toBeNull();
    expect(container.textContent).toBe('');
    expect(document.querySelector('.remembered')).toBeNull();
    expect(document.querySelector('.apply-remembered-dock')).toBeNull();
  });

  it('shows the review panel with filled fields and the unmapped question prompt', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.getByText('Review before submit')).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.getByText('ada@example.com')).toBeTruthy();
    expect(screen.getByPlaceholderText('Your answer…')).toBeTruthy();
    // remember button disabled until an answer is typed
    expect((screen.getByText('Remember') as HTMLButtonElement).disabled).toBe(true);
  });

  it('typing an answer enables Remember and calls onLearn with question + answer', () => {
    const onLearn = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={onLearn} />);
    const input = screen.getByPlaceholderText('Your answer…');
    fireEvent.change(input, { target: { value: 'Great team and stack.' } });
    const remember = screen.getByText('Remember') as HTMLButtonElement;
    expect(remember.disabled).toBe(false);
    fireEvent.click(remember);
    expect(onLearn).toHaveBeenCalledWith('Why do you want to work at Acme?', 'Great team and stack.');
  });

  it('submit button calls onSubmit with the review jobId and typed answers (issue #32)', () => {
    const onSubmit = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={onSubmit} onLearn={() => {}} />);
    // Issue #32 (features-6): a required unmapped question must be answered
    // before Submit is enabled.
    const submit = screen.getByText('Submit application') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Your answer…'), {
      target: { value: 'Great team and stack.' }
    });
    fireEvent.click(screen.getByText('Submit application'));
    expect(onSubmit).toHaveBeenCalledWith('j1', { q1: 'Great team and stack.' });
  });

  it('submit button is disabled while submitting (issue #23 double-submit race)', () => {
    const onSubmit = vi.fn();
    const { rerender } = render(
      <ApplyPanel queue={QUEUE} review={REVIEW} submitting={true} onSubmit={onSubmit} onLearn={() => {}} />
    );
    const btn = screen.getByText('Submitting…') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(onSubmit).not.toHaveBeenCalled();
    // The review has an unanswered required question, so Submit also stays
    // disabled after submitting=false (issue #32: required-question guard).
    rerender(<ApplyPanel queue={QUEUE} review={REVIEW} submitting={false} onSubmit={onSubmit} onLearn={() => {}} />);
    const enabled = screen.getByText('Submit application') as HTMLButtonElement;
    expect(enabled.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Your answer…'), {
      target: { value: 'Great team and stack.' }
    });
    const ready = screen.getByText('Submit application') as HTMLButtonElement;
    expect(ready.disabled).toBe(false);
    fireEvent.click(ready);
    expect(onSubmit).toHaveBeenCalledWith('j1', { q1: 'Great team and stack.' });
  });

  it('ledger contract: no start button — runs start from chat (flow step 7)', () => {
    render(<ApplyPanel queue={QUEUE} review={null} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.queryByText('Start applying')).toBeNull();
  });

  // v12 QA blocker D3: a row stuck in `Filling…` had no Cancel button, so a
  // hung apply was un-cancellable from the UI.
  it('shows a Cancel button on filling rows and wires it to onCancel (v12 D3)', () => {
    const onCancel = vi.fn();
    render(
      <ApplyPanel
        queue={[
          { job_id: 'j3', title: 'Stuck Job', company: 'Initech', url: 'https://ats.example/j3', source: 'greenhouse', state: 'filling', error: '' }
        ]}
        review={null}
        onSubmit={() => {}}
        onCancel={onCancel}
        onLearn={() => {}}
      />
    );
    const cancel = screen.getByText('Cancel') as HTMLButtonElement;
    expect(cancel).toBeTruthy();
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledWith('j3');
  });

  it('does not show Cancel on non-filling, non-review rows', () => {
    render(<ApplyPanel queue={QUEUE} review={null} onCancel={() => {}} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.queryByText('Cancel')).toBeNull();
  });
});
