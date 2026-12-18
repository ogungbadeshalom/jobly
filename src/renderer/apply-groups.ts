import { ApplicationRowView } from './ApplyPanel';

/**
 * v0.4.1 Applications tab redesign: sectioning for the queue list. Pure
 * logic — no React — so the grouping contract is testable without a DOM.
 */
export type SectionKey = 'active' | 'completed' | 'failed';

export const SECTION_ORDER: SectionKey[] = ['active', 'completed', 'failed'];

export const SECTION_LABEL: Record<SectionKey, string> = {
  active: 'Active',
  completed: 'Recently completed',
  failed: 'Failed & skipped'
};

export interface QueueSection {
  key: SectionKey;
  label: string;
  rows: ApplicationRowView[];
  collapsedByDefault: boolean;
}

function sectionOf(row: ApplicationRowView): SectionKey {
  // Excluded rows are still state=queued but the user opted out — they are
  // "skipped", not active work.
  if (row.excluded) return 'failed';
  switch (row.state) {
    case 'queued':
    case 'filling':
    case 'awaiting-review':
      return 'active';
    case 'submitted':
    case 'interview':
      return 'completed';
    default:
      // failed, cancelled
      return 'failed';
  }
}

export function groupQueue(queue: ApplicationRowView[]): QueueSection[] {
  const byKey: Record<SectionKey, ApplicationRowView[]> = {
    active: [],
    completed: [],
    failed: []
  };
  for (const r of queue) byKey[sectionOf(r)].push(r);
  return SECTION_ORDER.map((key) => ({
    key,
    label: SECTION_LABEL[key],
    rows: byKey[key],
    collapsedByDefault: key === 'failed'
  }));
}
