// @vitest-environment jsdom
// Issue #362 defect 3: the "Started" narration must not appear twice — when
// the handler already persisted the message to the conversation (res.assistant),
// the plan card must not render it again.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import PlanCard from '../src/renderer/PlanCard';
import RunCard from '../src/renderer/RunCard';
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

  it('the active job shows Filling ●; waiting jobs show Queued', () => {
    const { container } = render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(RunCard, { row: row('j1', 'filling'), expanded: true }),
        React.createElement(RunCard, { row: row('j2', 'queued'), expanded: false }),
        React.createElement(RunCard, { row: row('j3', 'queued'), expanded: false })
      )
    );
    expect(container.textContent).toContain('Filling ●');
    expect(container.textContent).toContain('Queued');
    expect((container.textContent.match(/Filling ●/g) ?? []).length).toBe(1);
  });

  it('a guided review hold shows Needs you ⏸', () => {
    const { container } = render(
      React.createElement(RunCard, {
        row: row('j1', 'awaiting-review'),
        expanded: true,
        blocker: { jobId: 'j1', kind: 'needs-user', message: 'Review before submit' }
      })
    );
    expect(container.textContent).toContain('Needs you ⏸');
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
