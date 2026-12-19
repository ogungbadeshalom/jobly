/**
 * Autonomy dial (v0.4.0). Maps to the user's explicit choice:
 *  - ask-first: every run waits for Proceed on the plan card
 *  - guided (default): plan auto-proceeds; each submit waits for review
 *  - full-auto: runs and auto-submits at awaiting-review, while all hard
 *    safety gates (state-machine transition, captcha/OTP blocker pauses,
 *    unanswered-required questions) stay in force.
 */
export type AutonomyMode = 'ask-first' | 'guided' | 'full-auto';

export const AUTONOMY_MODES: AutonomyMode[] = ['ask-first', 'guided', 'full-auto'];
export const DEFAULT_AUTONOMY_MODE: AutonomyMode = 'guided';

export function normalizeAutonomyMode(value: unknown): AutonomyMode {
  return value === 'ask-first' || value === 'full-auto' ? value : 'guided';
}

/** Full-auto may auto-approve only when no required question is unanswered. */
export function shouldAutoSubmit(
  mode: AutonomyMode,
  payload: { unansweredRequired?: string[] | null }
): boolean {
  return mode === 'full-auto' && (payload.unansweredRequired?.length ?? 0) === 0;
}

/**
 * Plan-card gating (v0.4.0 defect 2): ask-first AND guided render the plan
 * card at run start and wait for Proceed; only full-auto starts immediately
 * (per-job submit review differences aside, hard gates never bypassed).
 */
export function waitsForProceed(mode: AutonomyMode): boolean {
  return mode !== 'full-auto';
}
