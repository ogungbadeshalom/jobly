// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import PlanCard from '../src/renderer/PlanCard';
import { buildPlanCard } from '../src/main/apply-plan';

const rows = [
  { job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 },
  { job_id: 'j2', title: 'Frontend Engineer', company: 'Globex', fit_score: 88, state: 'queued', excluded: 0 }
];

afterEach(() => cleanup());

describe('PlanCard', () => {
  it('renders job rows, per-job action, autonomy line and buttons', () => {
    const plan = buildPlanCard(rows, 'ask-first');
    render(React.createElement(PlanCard, { plan, queue: [], onProceed: vi.fn(), onCancel: vi.fn() }));
    expect(screen.getByText(/Plan — Apply to 2 best-fit jobs/i)).toBeTruthy();
    expect(screen.getByText(/Acme Corp/)).toBeTruthy();
    expect(screen.getByText(/Senior Engineer/)).toBeTruthy();
    expect(screen.getAllByText(/will fill/i).length).toBe(2);
    expect(screen.getByText(/Ask-first/i)).toBeTruthy();
    expect(screen.getAllByText(/nothing runs until you/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /proceed/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeTruthy();
  });

  it('proceed starts the run and shows the outcome', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    const onProceed = vi.fn(async () => ({
      ok: true,
      started: true,
      queued: 2,
      message: 'Started — working through 2 jobs now.',
      plan: { ...plan, status: 'started' as const }
    }));
    render(React.createElement(PlanCard, { plan, queue: [], onProceed, onCancel: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: /proceed/i }));
    await waitFor(() => expect(onProceed).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/started/i)).toBeTruthy();
  });

  it('cancel is a no-op with a confirmation message', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    const onProceed = vi.fn();
    const onCancel = vi.fn(async () => ({
      ok: true,
      message: 'Cancelled — nothing was started.',
      plan: { ...plan, status: 'cancelled' as const }
    }));
    render(React.createElement(PlanCard, { plan, queue: [], onProceed, onCancel }));
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(onProceed).not.toHaveBeenCalled();
    expect(await screen.findByText(/cancelled — nothing was started/i)).toBeTruthy();
  });

  it('binds rows to the live apply queue state', () => {
    const plan = buildPlanCard(rows, 'guided');
    const queue = [
      { id: 1, job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', url: '', source: '', state: 'awaiting-review', error: '', excluded: 0 },
      { id: 2, job_id: 'j2', title: 'Frontend Engineer', company: 'Globex', url: '', source: '', state: 'filling', error: '', excluded: 0 }
    ];
    render(React.createElement(PlanCard, { plan, queue: queue as never, onProceed: vi.fn(), onCancel: vi.fn() }));
    expect(screen.getByText(/awaiting your review/i)).toBeTruthy();
    expect(screen.getByText(/filling/i)).toBeTruthy();
  });
});
