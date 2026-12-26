// @vitest-environment jsdom
// Issue #362 defect 3: the "Started" narration must not appear twice — when
// the handler already persisted the message to the conversation (res.assistant),
// the plan card must not render it again.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import PlanCard from '../src/renderer/PlanCard';
import RunStatusCard from '../src/renderer/RunStatusCard';
import { buildPlanCard } from '../src/main/apply-plan';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

afterEach(() => cleanup());

const plan = () =>
  buildPlanCard(
    [{ job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 }],
    'guided'
  );

describe('#362 — run cards show per-job states, one Filling at a time', () => {
  const row = (id: string, state: ApplicationRowView['state']): ApplicationRowView => ({
    job_id: id,
    title: 'Senior Engineer',
    company: 'Acme Corp',
    url: '',
    source: '',
    state,
    error: ''
  });

  it('r33: the active job shows the Running pill (once); waiting jobs show Queued chips', () => {
    const { container } = render(
      React.createElement(RunStatusCard, {
        rows: [row('j1', 'filling'), row('j2', 'queued'), row('j3', 'queued')],
        runLive: true
      })
    );
    expect(container.textContent).toContain('Filling the application form');
    expect(container.textContent).toContain('Queued');
    // Exactly ONE active-state pill — the waiting rows are chips, never a
    // second "Running".
    expect((container.textContent.match(/Running/g) ?? []).length).toBe(1);
    expect((container.textContent.match(/Queued:/g) ?? []).length).toBe(2);
  });

  it('a guided review hold shows the amber Needs you pill', () => {
    const { container } = render(
      React.createElement(RunStatusCard, {
        rows: [row('j1', 'awaiting-review')],
        runLive: true,
        blocker: { jobId: 'j1', kind: 'needs-user', message: 'Review before submit' }
      })
    );
    expect(container.textContent).toContain('Needs you');
    expect(container.textContent).toContain('Paused — waiting for you (the form is filled)');
    expect(screen.getByTestId('run-card-blocker')).toBeTruthy();
  });
});

describe('#362 — no duplicate Started narration', () => {
  it('does not render the message in the card when it was persisted to the chat', async () => {
    const onProceed = vi.fn(async () => ({
      ok: true,
      started: true,
      queued: 1,
      message: 'Started — working through 1 job now.',
      assistant: { content: 'Started — working through 1 job now.' },
      plan: { ...plan(), status: 'started' as const }
    }));
    render(React.createElement(PlanCard, { plan: plan(), queue: [], onProceed, onCancel: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: /proceed/i }));
    await waitFor(() => expect(onProceed).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(/working through 1 job/i)).toBeNull());
  });

  it('still renders the message when nothing was persisted (no conversation)', async () => {
    const onProceed = vi.fn(async () => ({
      ok: true,
      started: true,
      queued: 1,
      message: 'Started — working through 1 job now.',
      plan: { ...plan(), status: 'started' as const }
    }));
    render(React.createElement(PlanCard, { plan: plan(), queue: [], onProceed, onCancel: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: /proceed/i }));
    expect(await screen.findByText(/working through 1 job/i)).toBeTruthy();
  });
});
