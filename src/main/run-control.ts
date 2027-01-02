// Issue #560 angle 4 — mid-run natural-language control, plain-words side.
// The mechanics are the existing store primitives (setState 'skipped',
// setExcluded + cancel); this module only speaks the honest narration.

export interface RunControlRow {
  jobId: string;
  title?: string;
  company?: string;
}

export type RunControlInput =
  | { action: 'skipped'; row: RunControlRow | null }
  | { action: 'company-skipped'; company: string; cancelled: number };

export function runControlNarration(input: RunControlInput): string {
  if (input.action === 'skipped') {
    if (!input.row) {
      return 'Nothing is being worked right now — there is no job to skip. Say "apply to jobs for me" to start a run.';
    }
    const who = [input.row.title, input.row.company].filter(Boolean).join(' at ');
    return `Skipped — I moved past ${who || 'that job'}. The run continues with the next job.`;
  }
  const rows = input.cancelled === 1 ? 'row' : 'rows';
  return `Skipped — nothing more will fire for ${input.company}. Its ${input.cancelled} queued ${rows} are cancelled; anything already submitted stays on record.`;
}
