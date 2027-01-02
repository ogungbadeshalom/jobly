import { describe, it, expect } from 'vitest';
import { groupQueue, SECTION_ORDER } from '../src/renderer/apply-groups';
import { ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * v0.4.1 Applications tab redesign: the flat queue list grew unbounded and
 * "scattered". Contract:
 * - Fixed sections in order: Active (queued/filling/awaiting-review),
 *   Completed (submitted/interview), Failed (state=failed EXACTLY),
 *   Skipped & won't apply (skipped/cancelled/excluded).
 * - Each section is { key, label, rows, collapsedByDefault }.
 * - Rows keep their queue order inside a section; sections with no rows are
 *   still returned (the UI hides empties) so the shape is stable.
 *
 * Issue #551 update: the failed section previously swallowed excluded and
 * cancelled rows, so the panel's count (58) disagreed with the Analytics
 * Failed tile (12) — two denominators side by side. The failed section is
 * now EXACTLY state=failed so the two surfaces reconcile; everything the
 * analytics does not count as failed moved to its own collapsed section.
 */

const row = (
  id: string,
  state: ApplicationRowView['state'],
  excluded = 0
): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: '',
  excluded
});

describe('groupQueue', () => {
  it('orders sections Active → Completed → Failed → Skipped & won\'t apply', () => {
    const groups = groupQueue([
      row('f', 'failed'),
      row('s', 'submitted'),
      row('a', 'awaiting-review'),
      row('q', 'queued')
    ]);
    expect(groups.map((g) => g.key)).toEqual(['active', 'completed', 'failed', 'stopped']);
    expect(groups[0].rows.map((r) => r.job_id)).toEqual(['a', 'q']);
    expect(groups[1].rows.map((r) => r.job_id)).toEqual(['s']);
    expect(groups[2].rows.map((r) => r.job_id)).toEqual(['f']);
  });

  it('issue #551: excluded and cancelled rows are NOT failures — they sit in Skipped & won\'t apply', () => {
    const groups = groupQueue([row('x', 'queued', 1), row('c', 'cancelled')]);
    const failed = groups.find((g) => g.key === 'failed');
    expect(failed?.rows).toEqual([]);
    const stopped = groups.find((g) => g.key === 'stopped');
    expect(stopped?.rows.map((r) => r.job_id)).toEqual(['x', 'c']);
  });

  it('issue #551: the failed section reconciles with the analytics Failed tile (state=failed only)', () => {
    const groups = groupQueue([row('f1', 'failed'), row('f2', 'failed'), row('sk', 'skipped')]);
    expect(groups.find((g) => g.key === 'failed')?.rows.map((r) => r.job_id)).toEqual(['f1', 'f2']);
    expect(groups.find((g) => g.key === 'failed')?.label).toBe('Failed');
  });

  it('excluded rows are not in Active even though their state is queued', () => {
    const groups = groupQueue([row('x', 'queued', 1), row('q', 'queued', 0)]);
    expect(groups[0].rows.map((r) => r.job_id)).toEqual(['q']);
  });

  it('marks failed and stopped collapsed by default, others expanded', () => {
    const groups = groupQueue([row('f', 'failed'), row('s', 'submitted'), row('x', 'queued', 1)]);
    expect(groups.find((g) => g.key === 'failed')?.collapsedByDefault).toBe(true);
    expect(groups.find((g) => g.key === 'stopped')?.collapsedByDefault).toBe(true);
    expect(groups.find((g) => g.key === 'completed')?.collapsedByDefault).toBe(false);
    expect(groups.find((g) => g.key === 'active')?.collapsedByDefault).toBe(false);
  });

  it('returns all four sections even when some are empty (stable shape)', () => {
    expect(groupQueue([]).map((g) => g.key)).toEqual(['active', 'completed', 'failed', 'stopped']);
    expect(groupQueue([]).every((g) => g.rows.length === 0)).toBe(true);
  });

  it('SECTION_ORDER is the canonical order', () => {
    expect(SECTION_ORDER).toEqual(['active', 'completed', 'failed', 'stopped']);
  });

  it('interview rows count as completed, not active', () => {
    const groups = groupQueue([row('i', 'interview')]);
    expect(groups.find((g) => g.key === 'completed')?.rows.map((r) => r.job_id)).toEqual(['i']);
  });
});
