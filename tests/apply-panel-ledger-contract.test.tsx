// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * C-Hybrid redesign, flow step 7 (docs/design-proposals.md): the Applications
 * panel is demoted to a READ-ONLY LEDGER.
 *  - NO start button, NO profile picker, NO config actions (runs start from
 *    chat now).
 *  - Ledger features stay: rows/outcomes, pagination, page-size, per-job log
 *    dialog, re-include, unknown-submit resolution, retry/remove/cancel.
 *  - The #244 dead-end explainer survives — but in ledger vocabulary (a
 *    re-include pointer, no "start applying" wording).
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

const ledgerProps = {
  review: null,
  onRetry: () => {}
} as const;

describe('ApplyPanel ledger contract (flow step 7)', () => {
  it('renders NO start button in any queue state', () => {
    render(<ApplyPanel {...ledgerProps} queue={[row('j1', 'queued'), row('j2', 'failed')]} />);
    expect(screen.queryByRole('button', { name: /start applying/i })).toBeNull();
    expect(screen.queryByText(/in queue|startable/i)).toBeNull();
  });

  it('renders NO profile picker even when legacy props are passed', () => {
    render(
      <ApplyPanel
        {...ledgerProps}
        queue={[row('j1', 'queued')]}
        profileId="default"
        onProfileChange={() => {}}
      />
    );
    expect(screen.queryByTestId('profile-picker')).toBeNull();
  });

  it('dead-end explainer still appears when every queued row is excluded — ledger wording', () => {
    render(
      <ApplyPanel
        {...ledgerProps}
        queue={[row('j1', 'queued', { excluded: 1 }), row('j2', 'queued', { excluded: 1 })]}
        onToggleExcluded={() => {}}
      />
    );
    const hint = screen.getByTestId('apply-start-hint');
    expect(hint.textContent).toMatch(/re-include/i);
    // no longer promises a start button that doesn't exist
    expect(hint.textContent).not.toMatch(/start applying/i);
  });

  it('ledger features retained: pagination + re-include + log dialog + verify resolution', () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`q${i}`, 'queued'));
    const onToggleExcluded = vi.fn();
    const onGetJobLog = vi.fn(() => Promise.resolve([]));
    const onVerify = vi.fn();
    render(
      <ApplyPanel
        {...ledgerProps}
        variant="tab"
        // u1 must sit inside page 1 of the Active section (first 20 rows),
        // so the later view-log/verify assertions find it rendered.
        queue={[
          row('u1', 'unknown-submit', { error: 'outcome unknown' }),
          ...many,
          row('x1', 'queued', { excluded: 1 })
        ]}
        onToggleExcluded={onToggleExcluded}
        onGetJobLog={onGetJobLog}
        onVerify={onVerify}
      />
    );
    // pagination
    expect(screen.getByRole('button', { name: 'Page 2' })).toBeTruthy();
    // re-include (issue #551: excluded rows live in the stopped section now)
    fireEvent.click(screen.getByTestId('section-stopped'));
    fireEvent.click(screen.getByRole('button', { name: /re-include/i }));
    expect(onToggleExcluded).toHaveBeenCalledWith('x1', false);
    // log dialog opens
    fireEvent.click(screen.getByTestId(`view-log-u1`));
    expect(screen.getByTestId('job-log-dialog')).toBeTruthy();
    // unknown-submit resolution pair
    expect(screen.getByTestId(`verify-u1`)).toBeTruthy();
    expect(screen.getByTestId(`resolve-submitted-u1`)).toBeTruthy();
  });
});
