/**
 * v2 item 2: map apply-queue state changes to chat status narration.
 * Pure so the renderer-visible wording is testable without Electron.
 */
export function applyStatusFor(
  row: { company?: string; error?: string } | null | undefined,
  state: string
): string | null {
  const company = row?.company || 'the company';
  switch (state) {
    case 'filling':
      return `Opening application at ${company}…`;
    case 'awaiting-review':
      return 'Paused for your review';
    case 'submitted':
      return `Application submitted at ${company}`;
    case 'failed':
      return `Application at ${company} failed${row?.error ? ` — ${row.error}` : ''}`;
    case 'cancelled':
      return `Application at ${company} cancelled — won't apply`;
    default:
      return null;
  }
}
