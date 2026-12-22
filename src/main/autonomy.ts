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

// ─── C-Hybrid Phase 1, Task 2 (docs/design-proposals.md Q4 resolution) ──────

/**
 * "Review before submitting" preference (default FALSE = auto-submit on).
 * When FALSE, rows reaching awaiting-review submit automatically — UNLESS
 * the strengthened gate refuses (see autoSubmitGateVerdict). When TRUE,
 * every job pauses at the review gate as today.
 *
 * Combined with the autonomy dial: auto-submit requires full-auto AND
 * review-before-submit off AND a clean gate. (shouldAutoSubmit above keeps
 * its old contract for existing callers/tests.)
 */
export function shouldAutoSubmitWithReviewPref(
  reviewBeforeSubmit: boolean,
  unansweredRequired: Array<string | { label?: string }> | null | undefined
): boolean {
  if (reviewBeforeSubmit) return false;
  return (unansweredRequired?.length ?? 0) === 0;
}

/**
 * The strengthened pre-submit gate (Q4 builder-check addition). Returns the
 * routing verdict for a row that reached awaiting-review with auto-submit
 * enabled:
 *  - 'submit'    → auto-submit (clean payload);
 *  - 'needs-user'→ route to NEEDS_USER (awaiting-review + persisted blocker)
 *                  — unanswered required questions or forbidden-field
 *                  ASK_USER results exist; the gate REFUSES, never weakens;
 *  - 'review'    → reviewBeforeSubmit is ON: pause for review as today.
 *
 * Forbidden fields ALWAYS resolve ASK_USER regardless of the toggle (closed
 * vocabulary hard rule) — the caller passes them in askUserLabels; presence
 * of ANY of them forces 'needs-user' even when the list is otherwise empty.
 */
export function autoSubmitGateVerdict(
  reviewBeforeSubmit: boolean,
  unansweredRequired: Array<string | { label?: string }> | null | undefined,
  askUserLabels: string[] | null | undefined
): 'submit' | 'needs-user' | 'review' {
  if (reviewBeforeSubmit) return 'review';
  if ((unansweredRequired?.length ?? 0) > 0) return 'needs-user';
  if ((askUserLabels?.length ?? 0) > 0) return 'needs-user';
  return 'submit';
}

/**
 * Issue #362: the pre-submit verdict WITH the autonomy dial applied. Guided
 * and ask-first promise "I'll pause for your review before each submission"
 * (the plan card's own line) — they must NEVER auto-submit, even with a clean
 * payload and review-before-submit off. Only full-auto can; its gate is
 * autoSubmitGateVerdict, unchanged. The row stays awaiting-review, which the
 * RunCard renders as "Needs you ⏸".
 */
export function submitGateVerdict(
  mode: AutonomyMode,
  reviewBeforeSubmit: boolean,
  unansweredRequired: Array<string | { label?: string }> | null | undefined,
  askUserLabels: string[] | null | undefined
): 'submit' | 'needs-user' | 'review' {
  if (mode !== 'full-auto') return 'review';
  return autoSubmitGateVerdict(reviewBeforeSubmit, unansweredRequired, askUserLabels);
}
