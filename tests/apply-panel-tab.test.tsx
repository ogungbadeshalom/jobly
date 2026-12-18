// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * v0.4.1 Applications tab redesign — tab variant only:
 * - compact one-line rows (title + company + status chip),
 * - grouped sections Active / Recently completed / Failed & skipped,
 * - failed section collapsed by default with a count in the header,
 * - 20 rows per section, "Show 20 more" reveals the rest.
 * All existing actions (retry/remove/cancel/exclude/review) stay wired.
 */

afterEach(() => cleanup());

const row = (
  id: string,
  state: ApplicationRowView['state'],
  over: Partial<ApplicationRowView> = {}
): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: '',
  ...over
});

function renderTab(queue: ApplicationRowView[], props: Record<string, unknown> = {}) {
  return render(
    <ApplyPanel
      variant="tab"
      queue={queue}
      review={null}
      onStart={() => {}}
      onSubmit={() => {}}
      onLearn={() => {}}
      onRetry={() => {}}
      {...props}
    />
  );
}

describe('ApplyPanel tab variant — grouped compact layout', () => {
  it('renders section headers Active / Recently completed / Failed & skipped', () => {
    renderTab([
      row('j1', 'queued'),
      row('j2', 'submitted'),
      row('j3', 'failed', { error: 'wall hit' })
    ]);
    expect(screen.getByText('Active')).toBeTruthy();
    expect(screen.getByText('Recently completed')).toBeTruthy();
    expect(screen.getByText('Failed & skipped')).toBeTruthy();
  });

  it('failed section is collapsed by default with a count in the header; rows are hidden', () => {
    renderTab([row('j1', 'failed'), row('j2', 'failed'), row('j3', 'cancelled'), row('j4', 'queued')]);
    const header = screen.getByTestId('section-failed');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(header.textContent).toContain('3');
    expect(screen.queryByText('Job j1')).toBeNull();
    // expanding reveals the failed rows
    fireEvent.click(header);
    expect(screen.getByText('Job j1')).toBeTruthy();
    expect(screen.getByText('Job j3')).toBeTruthy();
  });

  it('active and completed sections are expanded by default', () => {
    renderTab([row('j1', 'queued'), row('j2', 'submitted')]);
    expect(screen.getByTestId('section-active').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('section-completed').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Job j1')).toBeTruthy();
    expect(screen.getByText('Job j2')).toBeTruthy();
  });

  it('empty sections are not rendered', () => {
    renderTab([row('j1', 'queued')]);
    expect(screen.queryByText('Recently completed')).toBeNull();
    expect(screen.queryByText('Failed & skipped')).toBeNull();
  });

  it('one-line rows carry title, company and a status chip', () => {
    renderTab([row('j1', 'awaiting-review'), row('j2', 'submitted')]);
    const r1 = screen.getByText('Job j1').closest('.apply-row');
    expect(r1?.className).toContain('compact');
    expect(r1?.textContent).toContain('Acme');
    expect(r1?.textContent).toContain('Awaiting your review');
    const chip = r1?.querySelector('.apply-state');
    expect(chip).toBeTruthy();
  });

  it('keeps action buttons wired: retry on failed rows, cancel on filling rows', () => {
    const onRetry = vi.fn();
    const onCancel = vi.fn();
    renderTab(
      [row('j1', 'failed', { error: 'boom' }), row('j2', 'filling')],
      { onRetry, onCancel, onRemove: () => {} }
    );
    fireEvent.click(screen.getByTestId('section-failed'));
    fireEvent.click(screen.getByTestId('retry-j1'));
    expect(onRetry).toHaveBeenCalledWith('j1');
    fireEvent.click(screen.getByTestId('cancel-row-j2'));
    expect(onCancel).toHaveBeenCalledWith('j2');
  });

  it('excluded rows live in the failed section and keep their re-include control', () => {
    const onToggleExcluded = vi.fn();
    renderTab([row('j1', 'queued', { excluded: 1 })], { onToggleExcluded });
    fireEvent.click(screen.getByTestId('section-failed'));
    const btn = screen.getByRole('button', { name: /re-include/i });
    fireEvent.click(btn);
    expect(onToggleExcluded).toHaveBeenCalledWith('j1', false);
  });

  it('collapse state is user-toggleable and persists across re-renders (not reset by queue updates)', () => {
    const { rerender } = render(
      <ApplyPanel
        variant="tab"
        queue={[row('j1', 'failed')]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    fireEvent.click(screen.getByTestId('section-failed'));
    expect(screen.getByTestId('section-failed').getAttribute('aria-expanded')).toBe('true');
    // live queue update arrives — the expanded state must survive
    rerender(
      <ApplyPanel
        variant="tab"
        queue={[row('j1', 'failed'), row('j2', 'failed')]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByTestId('section-failed').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Job j2')).toBeTruthy();
  });

  it('shows first 20 rows per section with a "Show 20 more" button beyond that', () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many);
    expect(screen.getByText('Job q0')).toBeTruthy();
    expect(screen.getByText('Job q19')).toBeTruthy();
    expect(screen.queryByText('Job q20')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /show 20 more/i }));
    expect(screen.getByText('Job q20')).toBeTruthy();
    expect(screen.getByText('Job q24')).toBeTruthy();
  });

  it('hide-after-expand: the "Show more" button disappears once everything is visible', () => {
    const many = Array.from({ length: 21 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many);
    fireEvent.click(screen.getByRole('button', { name: /show 20 more/i }));
    expect(screen.queryByRole('button', { name: /show more/i })).toBeNull();
  });

  it('failed rows surface the error as row subtext, not a floating text node', () => {
    renderTab([row('j1', 'failed', { error: 'CAPTCHA never solved' })]);
    fireEvent.click(screen.getByTestId('section-failed'));
    const sub = screen.getByText('CAPTCHA never solved');
    expect(sub.className).toContain('apply-row-subtext');
  });

  it('interview preview still renders as row subtext', () => {
    renderTab([row('j1', 'interview', { interview_preview: 'Recruiter email matched' })]);
    const sub = screen.getByText('Recruiter email matched');
    expect(sub.className).toContain('apply-row-subtext');
  });

  it('Start applying button stays wired in the tab variant', () => {
    const onStart = vi.fn();
    renderTab([row('j1', 'queued')], { onStart });
    fireEvent.click(screen.getByRole('button', { name: /start applying/i }));
    expect(onStart).toHaveBeenCalled();
  });
});
