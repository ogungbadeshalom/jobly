import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';
import { canTransition } from '../src/main/apply-queue';

/**
 * Reproduction tests for issue #32: the review pause is broken at the moment
 * of use. Each test fails for the reason the issue describes.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  { job_id: 'j1', title: 'Senior Software Engineer', company: 'Acme', url: 'https://ats.example/j1', source: 'greenhouse', state: 'awaiting-review', error: '' }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [{ key: 'email', label: 'Email Address', value: 'ada@example.com' }],
  unmapped: [{ id: 'q1', label: 'Why do you want to work at Acme?' }],
  screenshot: null
};

// features-6: clicking Remember must make the answer part of the current
// application's submit — Submit must not fire without it reaching the payload.
describe('repro features-6: remembered answers never reach the current application', () => {
  it('Submit passes the typed unmapped answers into the submit payload', () => {
    const onSubmit = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={onSubmit} onLearn={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('Your answer…'), {
      target: { value: 'Great team and stack.' }
    });
    fireEvent.click(screen.getByText('Submit application'));
    // Expected: onSubmit receives the typed answer so the agent can fill it
    // into the live form before clicking submit. Actual (bug): only jobId.
    expect(onSubmit).toHaveBeenCalledWith('j1', { q1: 'Great team and stack.' });
  });

  it('Submit stays clickable while a required unmapped question has no answer (issue #436)', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    const submit = screen.getByText('Submit application') as HTMLButtonElement;
    // Issue #436 reverses the issue-32 disabled gate: it turned the primary
    // action into a SILENT no-op whenever an unmapped question stayed blank
    // (Ashby radio screening questions cannot be answered via a text input),
    // so the click now engages the agent exactly like the apply:submit seam.
    // The unanswered question stays visible above the button, and the main
    // process reports needs-human honestly instead of the UI pretending the
    // click never happened.
    expect(submit.disabled).toBe(false);
  });
});

// ux-4: Remember gives no confirmation.
describe('repro ux-4: no confirmation after Remember', () => {
  it('shows Saved confirmation and clears the input after a successful learn', async () => {
    const onLearn = vi.fn().mockResolvedValue({ ok: true });
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={onLearn} />);
    const input = screen.getByPlaceholderText('Your answer…') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Great team and stack.' } });
    fireEvent.click(screen.getByText('Remember'));
    await waitFor(() => {
      // Expected: visible confirmation + cleared input. Actual (bug): nothing.
      expect(screen.getByText('Saved ✓')).toBeTruthy();
      expect(input.value).toBe('');
    });
  });
});

// ux-1: no cancel path.
describe('repro ux-1: no way to cancel instead of submitting', () => {
  it('the state machine allows awaiting-review -> cancelled', () => {
    // Expected: a cancelled stop-state that never touches the page.
    // Actual (bug): transition is illegal — the only exits are submit or fail.
    expect(canTransition('awaiting-review', 'cancelled')).toBe(true);
    expect(canTransition('cancelled', 'queued')).toBe(false);
  });

  it('the review dialog offers a Cancel button that calls onCancel', () => {
    const onCancel = vi.fn();
    render(
      <ApplyPanel
        queue={QUEUE}
        review={REVIEW}
        onSubmit={() => {}}
        onCancel={onCancel}
        onLearn={() => {}}
      />
    );
    fireEvent.click(screen.getByText(/Cancel — don't apply/));
    expect(onCancel).toHaveBeenCalledWith('j1');
  });
});

// ux-3: submit failure is silent.
describe('repro ux-3: silent submit failure', () => {
  it('shows an error when the submit IPC reports failure', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('submit failed'));
    render(
      <ApplyPanel
        queue={QUEUE}
        review={REVIEW}
        submitting={true}
        onSubmit={onSubmit}
        onLearn={() => {}}
        submitError="submit failed"
      />
    );
    // Expected: the dialog surfaces the failure. Actual (bug): no error node.
    expect(screen.getByRole('alert').textContent).toContain('submit failed');
  });
});
