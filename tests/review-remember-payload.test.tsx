// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * QA r44 (#463 round): clicking "Remember" in the review card EMPTIED the
 * answer from the submit payload — ApplyPanel's learn() ran
 * `setAnswers(prev => ({...prev, [q.id]: ''}))` while its own comment
 * promises "Keep the answer in `answers` so Submit still carries it".
 * Measured live: 8 typed+Remembered answers → Submit refused with
 * "needs-human: required field(s) … have no answer" — exactly the
 * Remembered ones. r43's owner-typed answers could never have reached
 * the form.
 *
 * The contract: Remember saves for future runs AND the current Submit
 * still carries the typed value.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  { job_id: 'j1', title: 'Senior Software Engineer', company: 'Acme', url: 'https://ats.example/j1', source: 'greenhouse', state: 'awaiting-review', error: '' }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [],
  unmapped: [{ id: 'candidate.openQuestionAnswers.1.content', label: 'What is your nationality? *' }],
  screenshot: null
};

describe('r44: Remember keeps the answer in the Submit payload', () => {
  it('Submit carries the typed value after Remember', async () => {
    const onLearn = vi.fn().mockResolvedValue(undefined);
    const onSubmit = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={onSubmit} onLearn={onLearn} />);

    const input = screen.getByPlaceholderText('Your answer…') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Nigerian' } });

    fireEvent.click(screen.getByRole('button', { name: /remember/i }));
    await vi.waitFor(() => expect(screen.getByText('Saved ✓')).toBeTruthy());

    const submitBtn = screen.getByRole('button', { name: /submit application/i }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [, answers] = onSubmit.mock.calls[0];
    expect(answers['candidate.openQuestionAnswers.1.content']).toBe('Nigerian');
  });
});
