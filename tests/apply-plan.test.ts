import { describe, it, expect, vi } from 'vitest';
import {
  buildPlanCard,
  applyPlanAction,
  mergePlanRows,
  supersedePendingPlans,
  type PlanCard
} from '../src/main/apply-plan';

const rows = [
  { job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 },
  { job_id: 'j2', title: 'Frontend Engineer', company: 'Globex', fit_score: 88, state: 'queued', excluded: 0 },
  { job_id: 'j3', title: 'Full-stack', company: 'Initech', fit_score: null, state: 'queued', excluded: 0 }
];

describe('buildPlanCard', () => {
  it('builds a structured plan card with job rows and per-job action', () => {
    const plan = buildPlanCard(rows, 'guided');
    expect(plan.title).toMatch(/Apply to 3 best-fit jobs/i);
    expect(plan.jobs).toHaveLength(3);
    expect(plan.jobs[0]).toMatchObject({
      jobId: 'j1',
      company: 'Acme Corp',
      title: 'Senior Engineer',
      fitScore: 92,
      action: 'will fill'
    });
    expect(plan.jobs[2].fitScore).toBeNull();
    expect(plan.autonomyMode).toBe('guided');
    expect(plan.status).toBe('pending');
    expect(plan.buttons.proceed).toBe('Proceed');
    expect(plan.buttons.cancel).toBe('Cancel');
  });

  it('states the submission rule for each autonomy level', () => {
    const ask = buildPlanCard(rows, 'ask-first');
    expect(ask.submissionLine).toMatch(/nothing runs until you (click|press) Proceed/i);
    expect(ask.autonomyLine).toMatch(/Ask-first/i);

    const guided = buildPlanCard(rows, 'guided');
    expect(guided.submissionLine).toMatch(/review on each job/i);
    expect(guided.autonomyLine).toMatch(/Guided/i);

    const full = buildPlanCard(rows, 'full-auto');
    expect(full.submissionLine).toMatch(/submits without per-job review/i);
    expect(full.submissionLine).toMatch(/captcha|limits/i);
    expect(full.autonomyLine).toMatch(/Full-auto/i);
  });

  it('marks excluded rows as skipped', () => {
    const plan = buildPlanCard([{ ...rows[0], excluded: 1 }, rows[1]], 'guided');
    expect(plan.jobs[0].action).toBe('skipping (excluded)');
    expect(plan.jobs[1].action).toBe('will fill');
  });

  it('handles an empty queue with an explanatory title', () => {
    const plan = buildPlanCard([], 'guided');
    expect(plan.jobs).toEqual([]);
    expect(plan.title).toMatch(/no jobs/i);
  });
});

describe('mergePlanRows — live binding to apply:queue', () => {
  it('updates per-row state and action from live queue broadcasts', () => {
    const plan = buildPlanCard(rows, 'guided');
    const live = mergePlanRows(plan, [
      { job_id: 'j1', state: 'awaiting-review', excluded: 0 },
      { job_id: 'j2', state: 'filling', excluded: 0 },
      { job_id: 'j3', state: 'queued', excluded: 1 }
    ]);
    expect(live.jobs[0].state).toBe('awaiting-review');
    expect(live.jobs[0].action).toMatch(/review/i);
    expect(live.jobs[1].action).toMatch(/filling/i);
    expect(live.jobs[2].action).toMatch(/skip/i);
  });
});

describe('applyPlanAction', () => {
  it('proceed starts the run and marks the plan started', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    const start = vi.fn(async () => ({ ok: true, started: true, queued: 3 }));
    const res = await applyPlanAction('proceed', plan, { start });
    expect(start).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect(res.plan?.status).toBe('started');
  });

  it('cancel is a no-op with a confirmation message and never starts a run', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    const start = vi.fn(async () => ({ ok: true, started: true, queued: 3 }));
    const res = await applyPlanAction('cancel', plan, { start });
    expect(start).not.toHaveBeenCalled();
    expect(res.ok).toBe(true);
    expect(res.plan?.status).toBe('cancelled');
    expect(res.message).toMatch(/cancelled/i);
    expect(res.message).toMatch(/nothing was started|didn't start/i);
  });

  it('cancel is idempotent on an already-cancelled plan', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    plan.status = 'cancelled';
    const res = await applyPlanAction('cancel', plan, { start: vi.fn() });
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/nothing was started|already cancelled/i);
  });

  it('proceed reports a blocked run without pretending it started', async () => {
    const plan: PlanCard = buildPlanCard(rows, 'ask-first');
    const res = await applyPlanAction('proceed', plan, {
      start: async () => ({ ok: false, blocked: ['profile'], error: 'missing' })
    });
    expect(res.ok).toBe(false);
    expect(res.plan?.status).toBe('pending');
  });
});

// Issue #398: pending plan cards accumulated — each apply intent built a new
// plan without cancelling the previous one, so multiple cards had live
// Proceed buttons and a STALE plan (built from an earlier queue state) could
// be started. A new plan supersedes every still-pending plan; only the latest
// is actionable.
describe('issue #398 — superseding pending plans', () => {
  it('three consecutive apply intents leave exactly ONE pending plan (the latest)', () => {
    const plans = new Map<string, PlanCard>();
    const p1 = buildPlanCard(rows, 'ask-first');
    const p2 = buildPlanCard(rows, 'ask-first');
    const p3 = buildPlanCard(rows, 'ask-first');
    plans.set(p1.id, p1);
    supersedePendingPlans(plans, p2.id);
    plans.set(p2.id, p2);
    supersedePendingPlans(plans, p3.id);
    plans.set(p3.id, p3);
    const pending = [...plans.values()].filter((p) => p.status === 'pending');
    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe(p3.id);
    expect(plans.get(p1.id)?.status).toBe('superseded');
    expect(plans.get(p2.id)?.status).toBe('superseded');
  });

  it('already-cancelled or started plans are never re-marked superseded', () => {
    const plans = new Map<string, PlanCard>();
    const done = buildPlanCard(rows, 'ask-first');
    done.status = 'started';
    plans.set(done.id, done);
    const superseded = supersedePendingPlans(plans, 'new-plan');
    expect(superseded).toHaveLength(0);
    expect(plans.get(done.id)?.status).toBe('started');
  });

  it('proceed on a superseded plan never starts a run', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    plan.status = 'superseded';
    const start = vi.fn(async () => ({ ok: true, started: true, queued: 3 }));
    const res = await applyPlanAction('proceed', plan, { start });
    expect(start).not.toHaveBeenCalled();
    expect(res.started).toBeFalsy();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/replaced by a newer plan/i);
  });

  it('cancelling an older (superseded) plan still resolves it as cancelled', async () => {
    const plan = buildPlanCard(rows, 'ask-first');
    plan.status = 'superseded';
    const start = vi.fn(async () => ({ ok: true, started: true, queued: 3 }));
    const res = await applyPlanAction('cancel', plan, { start });
    expect(start).not.toHaveBeenCalled();
    expect(res.ok).toBe(true);
    expect(res.plan?.status).toBe('cancelled');
    expect(res.message).toMatch(/cancelled/i);
  });
});
