// Issue #112 defect 2: the ApplyPanel start button said "Nothing queued"
// while 41 rows existed — the label only distinguished canStart true/false.
// The label must reflect the actual queue count/state.
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { ApplyPanel, ApplicationRowView } from '../src/renderer/ApplyPanel';

const row = (jobId: string, state: ApplicationRowView['state']): ApplicationRowView => ({
  job_id: jobId,
  title: `Role ${jobId}`,
  company: 'Acme',
  url: `https://ats.example/${jobId}`,
  source: 'greenhouse',
  state,
  error: ''
});

describe('apply start button label reflects the queue (issue #112 defect 2)', () => {
  afterEach(() => cleanup());

  it('says "Nothing queued" only when the queue is actually empty', () => {
    render(
      <ApplyPanel
        queue={[]}
        review={{ jobId: 'j9', fields: [], unmapped: [], screenshot: null }}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByText('Nothing queued')).toBeTruthy();
  });

  it('never says "Nothing queued" while rows exist that are not startable', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'awaiting-review'), row('j2', 'failed'), row('j3', 'submitted')]}
        review={null}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.queryByText('Nothing queued')).toBeNull();
    expect(screen.getByText('3 in queue')).toBeTruthy();
  });

  it('shows the queued count when rows are ready to apply', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'queued'), row('j2', 'queued')]}
        review={null}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByText('Start applying')).toBeTruthy();
    // the header carries the live queue count in every state
    expect(screen.getByTestId('apply-queue-count').textContent).toBe('(2)');
  });
});
