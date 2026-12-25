/**
 * Issue #433 (e2e-qa r16, MEDIUM): agent Chrome not reaped after a
 * review-gate cancel — 13 orphan chrome.exe processes under the QA
 * chrome-profile outlived the run, holding a filled REAL application form
 * (PII: name/email/resume path) open unattended after the user explicitly
 * cancelled.
 *
 * The stop path already honors the #366/#374 reaper contract: the shell runs
 * killApplyBrowser(agent, agent.spawnedPid()) after the DB STOP commits. The
 * review-cancel (`apply:cancel`) and blocker-dismissal (`apply:blocker-
 * continue`) paths only moved the row — the browser survived both, which is
 * the leak r16 measured.
 *
 * maybeReapApplyBrowser is the shared decision both handlers run AFTER the
 * agent call: tear the spawned browser down exactly like stop does, but ONLY
 * when the run actually drained — rows still queued/filling/awaiting-review/
 * paused/unknown-submit own the browser (the #23 chain auto-advance reuses it
 * for the next job), so the reap fires exactly when nothing is left to
 * process. Terminal rows (cancelled/failed/submitted/interview) never block
 * it.
 *
 * Electron-free by design: the shell wires the real kill; tests pin the
 * decision.
 */

/** Row states that own the agent browser (the run is still live for them). */
export const ACTIVE_ROW_STATES: ReadonlySet<string> = new Set([
  'queued',
  'filling',
  'awaiting-review',
  'paused',
  'unknown-submit'
]);

export interface ReapDecisionDeps {
  /** Current queue rows (state is the only field read). */
  rows: Array<{ state: string }>;
  /** The stop path's teardown: killApplyBrowser(agent, agent.spawnedPid()). */
  kill: () => void;
}

/**
 * True = the run drained and `kill` fired (the #366/#374 teardown). False =
 * active rows remain — the browser serves them; touch nothing.
 */
export function maybeReapApplyBrowser(deps: ReapDecisionDeps): boolean {
  if (deps.rows.some((r) => ACTIVE_ROW_STATES.has(r.state))) return false;
  deps.kill();
  return true;
}
