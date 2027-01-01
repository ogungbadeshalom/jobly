import { ApplicationRowView } from './ApplyPanel';

/**
 * v0.4.1 Applications tab redesign: sectioning for the queue list. Pure
 * logic — no React — so the grouping contract is testable without a DOM.
 */
export type SectionKey = 'active' | 'completed' | 'failed' | 'stopped';

export const SECTION_ORDER: SectionKey[] = ['active', 'completed', 'failed', 'stopped'];

export const SECTION_LABEL: Record<SectionKey, string> = {
  active: 'Active',
  completed: 'Recently completed',
  // Issue #551: exactly state=failed — its count reconciles 1:1 with the
  // Analytics Failed tile (r47: the panel said 58, analytics said 12).
  failed: 'Failed',
  // Everything the analytics does NOT count as failed: skipped-state rows,
  // user-cancelled rows, and user-excluded ("won't apply") rows.
  stopped: "Skipped & won't apply"
};

export interface QueueSection {
  key: SectionKey;
  label: string;
  rows: ApplicationRowView[];
  collapsedByDefault: boolean;
}

function sectionOf(row: ApplicationRowView): SectionKey {
  switch (row.state) {
    case 'queued':
    case 'filling':
    case 'awaiting-review':
    // PR-C: outcome unknown — needs user action, keep it visible up top.
    case 'unknown-submit':
      // Excluded rows are still state=queued but the user opted out — not
      // active work, and never a failure (#551: they left the failed
      // section, whose count is the analytics denominator).
      return row.excluded ? 'stopped' : 'active';
    case 'submitted':
    case 'interview':
      return 'completed';
    case 'failed':
      return 'failed';
    default:
      // skipped, cancelled
      return 'stopped';
  }
}

export function groupQueue(queue: ApplicationRowView[]): QueueSection[] {
  const byKey: Record<SectionKey, ApplicationRowView[]> = {
    active: [],
    completed: [],
    failed: [],
    stopped: []
  };
  for (const r of queue) byKey[sectionOf(r)].push(r);
  return SECTION_ORDER.map((key) => ({
    key,
    label: SECTION_LABEL[key],
    rows: byKey[key],
    collapsedByDefault: key === 'failed' || key === 'stopped'
  }));
}

// ── Issue #263 (FR-1): numbered pagination helpers ────────────────────────
// Pure logic — no React — so the pagination contract is testable without a
// DOM. The UI (ApplyPanel tab variant) renders Page 1 … Page n controls from
// these.

/** Pages needed for `total` rows; a non-positive pageSize counts 1 row/page
 * (no division by zero), and an empty section still has one (empty) page. */
export function pageCount(total: number, pageSize: number): number {
  const size = pageSize > 0 ? Math.floor(pageSize) : 1;
  return Math.max(1, Math.ceil(Math.max(0, total) / size));
}

/** 1-based page clamped into [1, pageCount] — queue rows come and go live,
 * so a stored page can fall out of range at any render. */
export function clampPage(page: number, total: number, pageSize: number): number {
  const count = pageCount(total, pageSize);
  const p = Number.isFinite(page) ? Math.floor(page) : 1;
  return Math.min(count, Math.max(1, p));
}

export type PageWindowItem = number | 'gap';

/** Which page buttons to render: always the first and last page, ±1 around
 * the current page, and 'gap' ("…") where pages were skipped. Window is at
 * most 5 numbers + 2 gaps. */
export function pageWindow(total: number, current: number): PageWindowItem[] {
  return pageWindowSized(pageCount(total, 1), current);
}

function pageWindowSized(count: number, current: number): PageWindowItem[] {
  const cur = Math.min(count, Math.max(1, current));
  if (count <= 5) return Array.from({ length: count }, (_, i) => i + 1);
  const wanted = new Set<number>([1, count, cur - 1, cur, cur + 1]);
  const nums = [...wanted].filter((n) => n >= 1 && n <= count).sort((a, b) => a - b);
  const out: PageWindowItem[] = [];
  let prev = 0;
  for (const n of nums) {
    if (n - prev > 1) out.push('gap');
    out.push(n);
    prev = n;
  }
  return out;
}
