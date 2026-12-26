// @vitest-environment jsdom
// Phase 1 batch 2: run cards in chat + activity→chat-timeline plumbing.
// Design: docs/design-proposals.md §C-Hybrid steps 3-5 (2026-12-21).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import type { ActivityEventView } from '../src/renderer/AgentActivity';
import RunStatusCard, { featuredRowFor } from '../src/renderer/RunStatusCard';
import {
  cardStateFor,
  applyExecutionKey,
  isApplyExecution,
  applyEventBelongsTo
} from '../src/renderer/RunCard';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

afterEach(() => cleanup());

const row = (over: Partial<ApplicationRowView>): ApplicationRowView => ({
  job_id: 'j1',
  title: 'Senior Engineer',
  company: 'Acme Corp',
  url: '',
  source: '',
  state: 'queued',
  error: '',
  ...over
});

const ev = (over: Partial<ActivityEventView>): ActivityEventView => ({
  executionId: applyExecutionKey('run-3', 'j1'),
  type: 'tool_call',
  timestamp: 1000,
  operation: 'fillFields',
  humanReadable: 'Filling in the application form',
  status: 'running',
  ...over
});

describe('card state mapping (1:1 with apply-queue states)', () => {
  it('maps every queue state to exactly one card state, incl unknown-submit', () => {
    expect(cardStateFor('submitted')).toBe('submitted');
    expect(cardStateFor('queued')).toBe('queued'); // #362: queued ≠ filling
    expect(cardStateFor('filling')).toBe('filling');
    expect(cardStateFor('awaiting-review')).toBe('needs-user');
    expect(cardStateFor('failed')).toBe('failed');
    expect(cardStateFor('cancelled')).toBe('failed');
    expect(cardStateFor('unknown-submit')).toBe('unknown-submit');
    expect(cardStateFor('interview')).toBe('submitted');
  });

  it('never renders unknown-submit as success', () => {
    const { container } = render(<RunStatusCard rows={[row({ state: 'unknown-submit' })]} runLive />);
    expect(container.textContent).toContain('Outcome unknown — verifying submission');
    expect(container.textContent).not.toMatch(/Submitted ✓/);
  });
});

describe('RunStatusCard rendering (r33 — the grouped Option A card)', () => {
  it('renders a card with title/company and the state pill', () => {
    render(<RunStatusCard rows={[row({ state: 'filling' })]} runLive />);
    expect(screen.getByText('Acme Corp — Senior Engineer')).toBeTruthy();
    expect(screen.getByText('Running')).toBeTruthy();
  });

  it('the featured row wins the header; other rows render as chips', () => {
    const rows = [
      row({ job_id: 'j1', state: 'filling', company: 'Acme Corp', title: 'Senior Engineer' }),
      row({ job_id: 'j2', state: 'queued', company: 'Mochi', title: 'Backend Engineer' })
    ];
    const { container } = render(<RunStatusCard rows={rows} runLive />);
    expect(featuredRowFor(rows)!.job_id).toBe('j1');
    expect(screen.getByTestId('rss-chip-j2').textContent).toBe('⏳ Queued: Mochi — Backend Engineer');
    expect(container.textContent).toContain('Acme Corp — Senior Engineer');
  });

  it('activity shows for the featured job when expanded (auto-expands while filling)', () => {
    const { container } = render(
      <RunStatusCard
        rows={[row({ state: 'filling' })]}
        runLive
        runId="run-3"
        events={[ev({}), ev({ status: 'completed', humanReadable: 'Reading the application form', operation: 'extractFormFields' })]}
      />
    );
    expect(container.querySelector('.activity-list')).not.toBeNull();
    expect(container.textContent).toContain('Reading the application form');
  });

  it('failed featured row shows the failure reason as the context line', () => {
    render(
      <RunStatusCard
        rows={[row({ state: 'failed', error: 'infra failure: apply process died' })]}
        runLive={false}
      />
    );
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('Failed: infra failure: apply process died')).toBeTruthy();
  });
});

describe('needs-you inline in the card', () => {
  it('renders the blocker question inside the card with input + Answer & continue', () => {
    const onContinue = vi.fn();
    render(
      <RunStatusCard
        rows={[row({ state: 'awaiting-review' })]}
        runLive
        blocker={{ jobId: 'j1', kind: 'needs-user', message: 'Are you authorized to work in the US?' }}
        onContinue={onContinue}
      />
    );
    expect(screen.getByText(/authorized to work/)).toBeTruthy();
    expect(screen.getByTestId('run-card-answer-input')).toBeTruthy();
    fireEvent.change(screen.getByTestId('run-card-answer-input'), { target: { value: 'Yes' } });
    fireEvent.click(screen.getByTestId('run-card-answer-continue'));
    expect(onContinue).toHaveBeenCalledWith('j1', 'Yes');
  });

  it('continueJob IPC releases it — onContinue wired to blocker-continue path', () => {
    const onContinue = vi.fn();
    render(
      <RunStatusCard
        rows={[row({ state: 'awaiting-review' })]}
        runLive
        blocker={{ jobId: 'j1', kind: 'captcha', message: 'Solve the CAPTCHA' }}
        onContinue={onContinue}
      />
    );
    fireEvent.click(screen.getByTestId('run-card-answer-continue'));
    expect(onContinue).toHaveBeenCalledWith('j1', '');
  });
});

describe('stop from the card', () => {
  it('the Stop run BUTTON fires the stop callback (epoch transaction path)', () => {
    const onStop = vi.fn();
    render(<RunStatusCard rows={[row({ state: 'filling' })]} runLive onStop={onStop} />);
    expect(screen.getByTestId('run-card-stop').tagName).toBe('BUTTON');
    fireEvent.click(screen.getByTestId('run-card-stop'));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe('activity→chat-timeline plumbing', () => {
  it('re-keys apply executionIds as apply-<runId>-<jobId>', () => {
    expect(applyExecutionKey('run-3', 'j1')).toBe('apply-run-3-j1');
    expect(isApplyExecution('apply-run-3-j1')).toBe(true);
    expect(isApplyExecution('chat-4-turn')).toBe(false);
    expect(isApplyExecution('j1')).toBe(true);
  });

  it('routes apply events into the owning conversation only', () => {
    const run = { runId: 'run-3', chatId: 7 };
    expect(applyEventBelongsTo(applyExecutionKey('run-3', 'j1'), run, 7)).toBe(true);
    expect(applyEventBelongsTo(applyExecutionKey('run-3', 'j1'), run, 9)).toBe(false);
    expect(applyEventBelongsTo(applyExecutionKey('run-3', 'j1'), null, 7)).toBe(false);
    // chat/search events still scope by conversation id
    expect(applyEventBelongsTo('chat-7-x', run, 7)).toBe(true);
    expect(applyEventBelongsTo('chat-9-x', run, 7)).toBe(false);
    // run-less apply events (panel-started runs) stay global, as before
    expect(applyEventBelongsTo('j1', null, 7)).toBe(true);
  });
});
