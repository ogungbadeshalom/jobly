// Issue #560 — plain-words run reporting (the speak-easier rule).
// The deterministic pipeline produces honest verdicts; this module turns the
// run-outcomes ledger into a human summary for the chat: how many went
// through, what didn't and why, and where the evidence lives.

import type { RunOutcomeRecord } from './apply-run-outcomes';

export interface RunVerdictOptions {
  /** The run was stopped early (user stop / latch) — report the partial verdict. */
  stopped?: boolean;
  /** How many applications were planned (the denominator when known). */
  planned?: number;
}

/** The "did it work?" answer (issue #560 angle 5): the verdict + evidence in
 * human language, honest about a mid-run moment. */
export function runStatusReply(opts: {
  records: RunOutcomeRecord[];
  running?: boolean;
  planned?: number;
}): string {
  const final = (() => {
    const byJob = new Map<string, RunOutcomeRecord>();
    for (const r of opts.records) byJob.set(r.jobId, r);
    return [...byJob.values()];
  })();
  if (opts.running) {
    const submitted = final.filter((r) => r.outcome === 'submitted').length;
    if (final.length === 0) {
      return 'Still working — nothing has finished yet. The run is on it; the Applications panel shows every step as it happens.';
    }
    return `Still working — so far ${submitted} of ${opts.planned ?? final.length} went through. The Applications panel shows every attempt as it lands.`;
  }
  if (final.length === 0) {
    return "I haven't applied anywhere yet — no run has results. Say \"apply to jobs for me\" to start one.";
  }
  return runVerdictSummary(final);
}

function listNames(companies: string[]): string {
  if (companies.length <= 1) return companies[0] ?? '';
  if (companies.length <= 3) return companies.join(', ');
  return `${companies.slice(0, 3).join(', ')} and ${companies.length - 3} more`;
}

export function runVerdictSummary(records: RunOutcomeRecord[], opts: RunVerdictOptions = {}): string {
  const byJob = new Map<string, RunOutcomeRecord>();
  for (const r of records) byJob.set(r.jobId, r); // newest wins, same as the ledger replay
  const final = [...byJob.values()];

  if (final.length === 0) {
    return opts.stopped
      ? 'Stopped — no applications yet in that run. Everything still queued stays queued.'
      : 'That run has no applications yet — nothing was applied.';
  }

  const submitted = final.filter((r) => r.outcome === 'submitted');
  const failed = final.filter((r) => r.outcome === 'failed');
  const skipped = final.filter((r) => r.outcome === 'skipped');
  const cancelled = final.filter((r) => r.outcome === 'cancelled');

  const parts: string[] = [];
  const total = opts.planned ?? final.length;
  const opened = opts.stopped ? 'Stopped — so far' : 'Done —';

  if (failed.length === 0 && skipped.length === 0 && cancelled.length === 0) {
    parts.push(`${opened} all ${final.length} went through`);
  } else {
    parts.push(`${opened} ${submitted.length} of ${total} went through`);
  }

  if (failed.length > 0) {
    const lines = failed
      .map((r) => `${r.company}${r.reason ? ` (${r.reason})` : ''}`)
      .join(', ');
    parts.push(`${failed.length} didn't: ${lines}`);
  }
  if (skipped.length > 0) {
    const lines = skipped
      .map((r) => `${r.company}${r.reason ? ` (${r.reason})` : ''}`)
      .join(', ');
    parts.push(`${skipped.length} skipped: ${lines}`);
  }
  if (cancelled.length > 0) {
    parts.push(`${cancelled.length} cancelled before anything fired (${listNames(cancelled.map((r) => r.company))})`);
  }

  let summary = `${parts.join('. ')}.`;
  if (failed.length > 0 || skipped.length > 0) {
    summary += ` Every attempt is logged in the Applications panel.`;
  }
  return summary;
}
