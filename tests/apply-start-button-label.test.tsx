// C-Hybrid flow step 7: the ApplyPanel start button is GONE (runs start from
// chat). What this file pinned — the header queue count visible in every
// state, and the #244 dead-end explainer — must keep working in the ledger.
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { ApplyPanel, ApplicationRowView } from '../src/renderer/ApplyPanel';

const row = (jobId: string, state: ApplicationRowView['state'], over: Partial<ApplicationRowView> = {}): ApplicationRowView => ({
  job_id: jobId,
  title: `Role ${jobId}`,
  company: 'Acme',
  url: `https://ats.example/${jobId}`,
  source: 'greenhouse',
  state,
  error: '',
  ...over
});

describe('apply ledger header reflects the queue (issue #112 defect 2, demoted)', () => {
  afterEach(() => cleanup());

  it('never shows a start button in any state', () => {
    render(<ApplyPanel queue={[row('j1', 'queued'), row('j2', 'failed')]} review={null} onRetry={() => {}} />);
    expect(screen.queryByRole('button', { name: /start applying|nothing queued|in queue|startable/i })).toBeNull();
  });

  it('header carries the live queue count in every state', () => {
    render(<ApplyPanel queue={[row('j1', 'queued'), row('j2', 'queued')]} review={null} onRetry={() => {}} />);
    expect(screen.getByTestId('apply-queue-count').textContent).toBe('(2)');
  });

  it('an all-excluded queue shows the dead-end hint (ledger wording, no "start applying")', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'queued', { excluded: 1 }), row('j2', 'queued', { excluded: 1 })]}
        review={null}
        onRetry={() => {}}
        onToggleExcluded={() => {}}
      />
    );
    expect(screen.getByTestId('apply-start-hint').textContent).toMatch(/re-include/i);
    expect(screen.queryByTestId('apply-start-hint').textContent).not.toMatch(/start applying/i);
  });

  it('non-excluded queues show no dead-end hint', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'failed'), row('j2', 'awaiting-review'), row('j3', 'submitted')]}
        review={null}
        onRetry={() => {}}
      />
    );
    expect(screen.queryByTestId('apply-start-hint')).toBeNull();
  });
});
