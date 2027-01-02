// Issue #560 angle 3 — vague constraints as plan filters.
// "remote only" / "not Amazon" / "over 80k" constrain the plan pool before
// the count slices it. A row that cannot be verified against a filter is
// left out (fail-closed, the repo's #397 rule): an unmeasurable salary never
// qualifies a row for an over-80k plan.

import type { ChatFilter } from './chat-intent';

export interface FilterableJobRow {
  title?: unknown;
  company?: unknown;
  jobDescription?: unknown;
}

const REMOTE_RE = /\bremote\b|work\s+from\s+home|\bwfh\b/i;
const SALARY_RE = /\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s?(k\b)?|\$\s?(\d+)\s?k\b/i;

function asText(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function mentionsSalary(description: string): number | null {
  const m = SALARY_RE.exec(description);
  if (!m) return null;
  if (m[3] !== undefined) return Number(m[3]) * 1000; // $80k form
  const base = Number((m[1] ?? '').replace(/,/g, ''));
  if (!Number.isFinite(base)) return null;
  return m[2] ? base * 1000 : base; // $80,000 vs $80k via the k suffix
}

export function jobMatchesChatFilters(row: FilterableJobRow, filters: ChatFilter[]): boolean {
  const title = asText(row.title);
  const company = asText(row.company);
  const description = asText(row.jobDescription);
  for (const filter of filters) {
    switch (filter.kind) {
      case 'remoteOnly':
        if (!REMOTE_RE.test(`${title} ${description}`)) return false;
        break;
      case 'excludeCompany': {
        const needle = filter.company.toLowerCase();
        if (company.toLowerCase().includes(needle)) return false;
        break;
      }
      case 'minSalary': {
        const salary = mentionsSalary(description);
        if (salary === null || salary < filter.amount) return false;
        break;
      }
    }
  }
  return true;
}

/** The plain-words name of a filter, for the saved-rule confirmation. */
export function describeChatFilter(filter: ChatFilter): string {
  switch (filter.kind) {
    case 'remoteOnly':
      return 'remote only';
    case 'excludeCompany':
      return `never ${filter.company}`;
    case 'minSalary':
      return `only jobs over $${Math.round(filter.amount / 1000)}k`;
  }
}

/** Stable identity of a filter, for dedupe + preference keys. */
export function chatFilterKey(f: ChatFilter): string {
  return f.kind === 'excludeCompany'
    ? `excludeCompany:${f.company.toLowerCase()}`
    : f.kind;
}

/** Persisted "always" preferences meet the message's one-off filters —
 * preferences first, message filters after, duplicates collapsed. */
export function mergeChatFilters(persisted: ChatFilter[], messageFilters: ChatFilter[]): ChatFilter[] {
  const merged: ChatFilter[] = [];
  const seen = new Set<string>();
  for (const filter of [...persisted, ...messageFilters]) {
    const k = chatFilterKey(filter);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(filter);
  }
  return merged;
}
