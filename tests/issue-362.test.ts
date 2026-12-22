// Issue #362: RunCard state machine + narration correctness.
// 1. Only the ACTIVE job's card shows "Filling ●" — queued rows show "Queued".
// 2. Guided-mode review hold surfaces as "Needs you ⏸" (never auto-submit).
// 3. Narration counts = the plan's will-fill count; stop counts partition the
//    queue exactly (filled + failed + cancelled + skipped + excluded = total).
import { describe, it, expect, vi } from 'vitest';
import { applyPlanAction, buildPlanCard, type PlanCard } from '../src/main/apply-plan';
import { cardStateFor } from '../src/renderer/RunCard';
import { partitionQueueForStop, QueueManager, type QueueRowLike } from '../src/main/queue-manage';
import { autoSubmitGateVerdict, submitGateVerdict } from '../src/main/autonomy';

describe('#362 defect 1 — card state comes from the actual row state', () => {
  it('maps queued rows to a distinct queued card state, not Filling', () => {
    expect(cardStateFor('queued')).toBe('queued');
    expect(cardStateFor('paused')).toBe('queued');
  });

  it('only a filling row maps to the filling card', () => {
    expect(cardStateFor('filling')).toBe('filling');
    expect(cardStateFor('submitted')).toBe('submitted');
    expect(cardStateFor('interview')).toBe('submitted');
    expect(cardStateFor('awaiting-review')).toBe('needs-user');
    expect(cardStateFor('failed')).toBe('failed');
    expect(cardStateFor('cancelled')).toBe('failed');
    expect(cardStateFor('unknown-submit')).toBe('unknown-submit');
  });
});

describe('#362 defect 3a — Started narration counts the plan will-fill jobs', () => {
  const twentyThree = (excludedFrom: number) =>
    Array.from({ length: 23 }, (_, i) => ({
      job_id: `j${i + 1}`,
      title: `Role ${i + 1}`,
      company: `Co ${i + 1}`,
      fit_score: 100 - i,
      state: 'queued',
      excluded: i < excludedFrom ? 1 : 0
    }));

  it('narrates the will-fill count (3), never the raw queue length (23)', async () => {
    const plan = buildPlanCard(twentyThree(20), 'guided');
    expect(plan.jobs.filter((j) => j.action === 'will fill')).toHaveLength(3);
    const res = await applyPlanAction('proceed', plan, {
      start: async () => ({ ok: true, started: true, queued: 23 })
    });
    expect(res.message).toMatch(/\b3 job/);
    expect(res.message).not.toMatch(/23 job/);
  });

  it('a fully-excluded plan does not claim to start', async () => {
    const plan = buildPlanCard(twentyThree(23), 'guided');
    const res = await applyPlanAction('proceed', plan, {
      start: async () => ({ ok: true, started: true, queued: 23 })
    });
    expect(res.message).not.toMatch(/Started/);
  });

  it('a 3-job plan with no exclusions still says 3', async () => {
    const plan = buildPlanCard(twentyThree(20).slice(20), 'guided');
    const res = await applyPlanAction('proceed', plan, {
      start: async () => ({ ok: true, started: true, queued: 3 })
    });
    expect(res.message).toMatch(/\b3 job/);
  });
});

const stopRows = (over: Partial<Record<string, QueueRowLike['state'] | number>> = {}): QueueRowLike[] => {
  const rows: QueueRowLike[] = [];
  const push = (n: number, state: string, excluded: number, base: number) => {
    for (let i = 0; i < n; i++)
      rows.push({ job_id: `j${base + i}`, title: 'R', company: 'C', state, excluded });
  };
  push(1, 'filling', 0, 1);
  push(1, 'failed', 0, 2);
  push(1, 'submitted', 0, 3);
  push(20, 'queued', 0, 4);
  push(over.excludedCount as number, 'queued', 1, 100);
  return rows;
};

describe('#362 defect 3b — stop counts partition the queue exactly', () => {
  it('partition buckets sum to the queue total', () => {
    const rows = stopRows({ excludedCount: 0 });
    const p = partitionQueueForStop(rows);
    expect(rows).toHaveLength(23);
    expect(p.filled).toBe(1);
    expect(p.failed).toBe(1);
    expect(p.cancelled).toBe(1);
    expect(p.skipped).toBe(20);
    expect(p.excluded).toBe(0);
    expect(p.filled + p.failed + p.cancelled + p.skipped + p.excluded).toBe(rows.length);
  });

  it('already-excluded queued rows land in their own bucket', () => {
    const rows = stopRows({ excludedCount: 5 });
    const p = partitionQueueForStop(rows);
    expect(p.skipped).toBe(20);
    expect(p.excluded).toBe(5);
    expect(p.filled + p.failed + p.cancelled + p.skipped + p.excluded).toBe(rows.length);
  });

  it('stop narration names every nonzero bucket so the counts add up', () => {
    const mgr = new QueueManager({
      rows: () => stopRows({ excludedCount: 0 }),
      stopAll: () => ({ ok: true, cancelled: 1, skipped: 20 }),
      removeRow: () => ({ ok: true }),
      setExcluded: () => ({ ok: true })
    });
    const res = mgr.stop();
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/1 cancelled/);
    expect(res.message).toMatch(/20 skipped/);
    expect(res.message).toMatch(/1 failed/);
    expect(res.message).toMatch(/1 submitted|1 filled/);
    expect(res.message).not.toMatch(/\b0 (cancelled|skipped|failed|submitted)/);
  });

  it('control-stop style narration also partitions (helper is shared)', () => {
    const rows = stopRows({ excludedCount: 2 });
    const p = partitionQueueForStop(rows);
    const msg = `Stopped. ${p.cancelled} cancelled, ${p.skipped} skipped, ${p.excluded} already excluded, ${p.failed} failed, ${p.filled} submitted.`;
    const nums = msg.match(/\d+/g)!.map(Number);
    expect(nums.reduce((a, b) => a + b, 0)).toBe(rows.length);
  });

  it('a fully idle queue narrates as idle', () => {
    const mgr = new QueueManager({
      rows: () => [],
      stopAll: () => ({ ok: true, cancelled: 0, skipped: 0 }),
      removeRow: () => ({ ok: true }),
      setExcluded: () => ({ ok: true })
    });
    expect(mgr.stop().message).toMatch(/idle/i);
  });
});

describe('#362 defect 2 — guided mode pauses for review on every job', () => {
  it('guided NEVER auto-submits, even with a clean payload and review pref off', () => {
    expect(submitGateVerdict('guided', false, [], [])).toBe('review');
    expect(submitGateVerdict('ask-first', false, [], [])).toBe('review');
  });

  it('full-auto keeps its existing gate (pref off + clean → submit)', () => {
    expect(submitGateVerdict('full-auto', false, [], [])).toBe('submit');
    expect(submitGateVerdict('full-auto', true, [], [])).toBe('review');
    expect(submitGateVerdict('full-auto', false, ['Required question'], [])).toBe('needs-user');
  });

  it('the underlying gate function is unchanged', () => {
    expect(autoSubmitGateVerdict(false, [], [])).toBe('submit');
    expect(autoSubmitGateVerdict(true, [], [])).toBe('review');
    expect(autoSubmitGateVerdict(false, ['q'], [])).toBe('needs-user');
  });
});
