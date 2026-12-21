/**
 * Phase 1 final batch (C-Hybrid step 5): needs-you Windows notifications.
 * Fired from the main process ONLY while the run is detached (the run card
 * is not visible — the user is watching otherwise). Pure gate + message
 * builder here; the Electron Notification call lives in index.ts.
 */

export function shouldNotifyRunNeedsYou(runAttached: boolean): boolean {
  return !runAttached;
}

export function runNeedsYouBody(runId: string, reason: string): string {
  const n = Number(/^run-(\d+)$/.exec(runId)?.[1] ?? runId.replace(/^run-/, ''));
  const label = Number.isFinite(n) ? `Run #${n}` : runId;
  return `${label} needs you: ${reason}`;
}
