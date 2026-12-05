// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';
import { Job, JobsModal } from '../src/renderer/JobsModal';
import App from './app-test-helpers';

/**
 * Issue #34 reproduction: review pause + queue progress are invisible to
 * keyboard and screen-reader users.
 *
 *  - ux-2: ApplyPanel state transitions are plain text spans with no
 *    aria-live, and the review dialog never receives focus.
 *  - ux-5: sidebar conversation items are plain divs with onClick (not
 *    focusable, no role); JobsModal checkboxes have no accessible name.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  { job_id: 'j1', title: 'Senior Software Engineer', company: 'Acme', url: 'https://ats.example/j1', source: 'greenhouse', state: 'awaiting-review', error: '' },
  { job_id: 'j2', title: 'Backend Engineer', company: 'Globex', url: 'https://ats.example/j2', source: 'greenhouse', state: 'queued', error: '' }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [{ key: 'email', label: 'Email Address', value: 'ada@example.com' }],
  unmapped: [],
  screenshot: null
};

const JOBS: Job[] = [
  { id: 'a', title: 'Senior Software Engineer', company: 'Acme', location: 'Remote', url: 'https://ats.example/a', source: 'greenhouse', description: '', fit: null }
];

// ── ux-2: review pause announced + focused ──────────────────────────────

describe('ux-2: review pause is announced and focused', () => {
  it('queue state changes are inside an aria-live region', () => {
    render(<ApplyPanel queue={QUEUE} review={null} onStart={() => {}} onSubmit={() => {}} onLearn={() => {}} />);
    const live = screen.getByText('Awaiting your review').closest('[aria-live]');
    expect(live).not.toBeNull();
    expect(live!.getAttribute('aria-live')).toBe('polite');
  });

  it('the review dialog receives keyboard focus when it appears', async () => {
    const { rerender } = render(<ApplyPanel queue={QUEUE} review={null} onStart={() => {}} onSubmit={() => {}} onLearn={() => {}} />);
    rerender(<ApplyPanel queue={QUEUE} review={REVIEW} onStart={() => {}} onSubmit={() => {}} onLearn={() => {}} />);
    await waitFor(() => {
      const el = document.activeElement;
      expect(el).not.toBeNull();
      expect(el!.closest('[role="dialog"]')).not.toBeNull();
    });
  });

  it('Escape in the review dialog closes it (focus returns to body/app)', async () => {
    const onDismiss = vi.fn();
    const { rerender } = render(
      <ApplyPanel queue={QUEUE} review={REVIEW} onDismissReview={onDismiss} onStart={() => {}} onSubmit={() => {}} onLearn={() => {}} />
    );
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalled();
  });
});

// ── ux-5: keyboard navigable sidebar + labeled checkboxes ───────────────

describe('ux-5: keyboard navigation and labels', () => {
  it('sidebar conversation items are focusable buttons with aria-current', async () => {
    const helpers = await import('./app-test-helpers');
    helpers.__setApiOverride({
      listConversations: () => Promise.resolve([
        { id: 1, title: 'First chat' },
        { id: 2, title: 'Second chat' }
      ])
    });
    render(helpers.renderApp());
    const item = await screen.findByRole('button', { name: 'First chat' });
    expect(item.tabIndex).not.toBe(-1);
    // active state is not color-only: aria-current marks it
    fireEvent.click(item);
    await waitFor(() => {
      const active = screen.getByRole('button', { name: 'First chat' });
      expect(active.getAttribute('aria-current')).toBe('true');
    });
  });

  it('JobsModal checkboxes have an accessible name', () => {
    render(<JobsModal open jobs={JOBS} busy={false} onClose={() => {}} onApprove={() => {}} />);
    const box = screen.getByRole('checkbox');
    expect((box as HTMLInputElement).labels && box.labels!.length > 0).toBe(true);
    expect(box.labels![0].textContent).toContain('Senior Software Engineer');
  });

  it('JobsModal closes on Escape', () => {
    const onClose = vi.fn();
    render(<JobsModal open jobs={JOBS} busy={false} onClose={onClose} onApprove={() => {}} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
