// @vitest-environment jsdom
// Phase 1 batch 2: run cards in chat + activity→chat-timeline plumbing.
// Design: docs/design-proposals.md §C-Hybrid steps 3-5 (2026-12-21).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import type { ActivityEventView } from '../src/renderer/AgentActivity';
import RunCard, {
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
    const { container } = render(<RunCard row={row({ state: 'unknown-submit' })} expanded />);
    expect(container.textContent).toContain('Unknown SUBMIT ?');
    expect(container.textContent).not.toMatch(/Submitted ✓/);
  });
});

describe('RunCard rendering', () => {
  it('renders a card with title/company and the state label', () => {
    render(<RunCard row={row({ state: 'filling' })} expanded={false} />);
    expect(screen.getByText('Acme Corp')).toBeTruthy();
    expect(screen.getByText(/Filling ●/)).toBeTruthy();
  });

  it('collapsed by default; ONLY the active job expanded', () => {
    const { container } = render(<RunCard row={row({ state: 'filling' })} expanded={false} events={[ev({})]} />);
    expect(container.querySelector('.activity-list')).toBeNull();

    const { container: open } = render(
      <RunCard row={row({ state: 'filling' })} expanded events={[ev({}), ev({ status: 'completed', humanReadable: 'Reading the application form', operation: 'extractFormFields' })]} />
    );
    expect(open.querySelector('.activity-list')).not.toBeNull();
    expect(open.textContent).toContain('Reading the application form');
  });

  it('failed card shows the failure taxonomy label', () => {
    render(<RunCard row={row({ state: 'failed', error: 'infra failure: apply process died' })} expanded={false} />);
    expect(screen.getByText(/Failed ✗/)).toBeTruthy();
  });
});

describe('needs-you inline in the card', () => {
  it('renders the blocker question inside the card with input + Answer & continue', () => {
    const onContinue = vi.fn();
    render(
      <RunCard
        row={row({ state: 'awaiting-review' })}
        expanded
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
      <RunCard
        row={row({ state: 'awaiting-review' })}
        expanded
        blocker={{ jobId: 'j1', kind: 'captcha', message: 'Solve the CAPTCHA' }}
        onContinue={onContinue}
      />
    );
    fireEvent.click(screen.getByTestId('run-card-answer-continue'));
    expect(onContinue).toHaveBeenCalledWith('j1', '');
  });
});

describe('stop from the card', () => {
  it('footer [Stop run] fires the stop callback (epoch transaction path)', () => {
    const onStop = vi.fn();
    render(<RunCard row={row({ state: 'filling' })} expanded onStop={onStop} />);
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
