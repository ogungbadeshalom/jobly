// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import PlanCard from '../src/renderer/PlanCard';
import { buildPlanCard, type PlanCard as PlanCardModel } from '../src/main/apply-plan';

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

  it('issue #391: heading derives from the plan rows at render time — 1 job', () => {
    const plan = buildPlanCard(rows.slice(0, 1), 'ask-first');
    render(React.createElement(PlanCard, { plan, queue: [], onProceed: vi.fn(), onCancel: vi.fn() }));
    expect(screen.getByText(/Plan — Apply to 1 best-fit job\b/i)).toBeTruthy();
    expect(screen.queryByText(/2 best-fit jobs/i)).toBeNull();
  });

  it('issue #391: heading derives from the plan rows at render time — 3 jobs', () => {
    const plan = buildPlanCard(
      [
        ...rows,
        { job_id: 'j3', title: 'Backend Engineer', company: 'Initech', fit_score: 84, state: 'queued', excluded: 0 }
      ],
      'ask-first'
    );
    render(React.createElement(PlanCard, { plan, queue: [], onProceed: vi.fn(), onCancel: vi.fn() }));
    expect(screen.getByText(/Plan — Apply to 3 best-fit jobs/i)).toBeTruthy();
    expect(screen.queryByText(/1 best-fit job\b/i)).toBeNull();
  });

  it('issue #391: heading recomputes when the plan rows shrink but the captured title is stale', () => {
    // Simulates a first-built plan whose captured title says 3, then the plan
    // is re-derived with only 1 row (e.g. jobs excluded or scoped after build).
    const three = buildPlanCard(
      [
        ...rows,
        { job_id: 'j3', title: 'Backend Engineer', company: 'Initech', fit_score: 84, state: 'queued', excluded: 0 }
      ],
      'ask-first'
    );
    const stale: PlanCardModel = { ...three, jobs: three.jobs.slice(0, 1) };
    render(React.createElement(PlanCard, { plan: stale, queue: [], onProceed: vi.fn(), onCancel: vi.fn() }));
    expect(screen.getByText(/Plan — Apply to 1 best-fit job\b/i)).toBeTruthy();
    expect(screen.queryByText(/3 best-fit jobs/i)).toBeNull();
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

// Issue #398: only the LATEST still-pending plan card may hold a live Proceed.
// Older cards render inert (no Proceed) but keep Cancel, which resolves
// inline on that card — no new bottom chat message.
describe('issue #398 — older plan cards are inert', () => {
  it('actionable=false hides Proceed but keeps Cancel on an older pending card', () => {
    const plan = buildPlanCard(rows, 'ask-first');
    const onProceed = vi.fn();
    render(
      React.createElement(PlanCard, { plan, queue: [], actionable: false, onProceed, onCancel: vi.fn() })
    );
    expect(screen.queryByRole('button', { name: /proceed/i })).toBeNull();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeTruthy();
    expect(onProceed).not.toHaveBeenCalled();
  });

  it('cancelling an older card resolves INLINE on that card, never a new bottom message', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    const onCancel = vi.fn(async () => ({
      ok: true,
      message: 'Cancelled — nothing was started.',
      plan: { ...plan, status: 'cancelled' as const }
    }));
    render(
      React.createElement(PlanCard, { plan, queue: [], actionable: false, onProceed: vi.fn(), onCancel })
    );
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    // Inline on the card:
    expect(await screen.findByText(/cancelled — nothing was started/i)).toBeTruthy();
    // The card is marked cancelled — no buttons remain on it.
    expect(screen.queryByRole('button', { name: /proceed/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /cancel/i })).toBeNull();
  });

  it('a superseded plan card renders inert with a note and no buttons', () => {
    const plan = buildPlanCard(rows, 'ask-first');
    const stale: PlanCardModel = { ...plan, status: 'superseded' as const };
    render(React.createElement(PlanCard, { plan: stale, queue: [], onProceed: vi.fn(), onCancel: vi.fn() }));
    expect(screen.getByTestId('plan-card-superseded').textContent).toMatch(/superseded/i);
    expect(screen.queryByRole('button', { name: /proceed/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /cancel/i })).toBeNull();
  });

  it('the latest pending card (actionable, default) keeps a live Proceed', () => {
    const plan = buildPlanCard(rows, 'ask-first');
    render(React.createElement(PlanCard, { plan, queue: [], onProceed: vi.fn(), onCancel: vi.fn() }));
    expect(screen.getByRole('button', { name: /proceed/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeTruthy();
  });
});
