/** Issue #558 §2 — the ranker blend (shared by every ordering surface). */

/** The blend weights (the owner's suggested 0.6/0.4 split). */
export const BLEND_LOCAL_WEIGHT: number;
export const BLEND_SERVER_WEIGHT: number;

/**
 * The server cross-encoder fit of a row (0-1), or null when unscored.
 * Reads `fit_score` / `ce_fit_score` (snake_case, the JobPond row shape) and
 * `ceFitScore` (camelCase, the queue/approval row shape).
 */
export function serverScoreOf(job: unknown): number | null;

/**
 * The local resume fit of a row (0-100), or null when unscored. Reads the
 * displayed-row shape (`fit.score`) and the queue-row shape (`fitScore`).
 */
export function localScoreOf(job: unknown): number | null;

/**
 * The blended rank key on a common 0-1 scale:
 * both exist → 0.6*(local/100) + 0.4*server; one-sided → the score's own
 * weighted contribution (local only → 0.6*(local/100); server only →
 * 0.4*server); neither → 0.
 */
export function blendKey(localScore: number | null, serverScore: number | null): number;

/** The blended rank key of a whole row (reads both score shapes). */
export function jobBlendKey(job: unknown): number;

/**
 * The blend comparator (descending). Ties → the higher SERVER score first
 * ("server score wins ties"); remaining ties → 0 (stable arrival order).
 */
export function compareByBlend(a: unknown, b: unknown): number;

/**
 * The no-resume fallback comparator (descending by the server score only).
 * Unscored rows keep arrival order after the scored ones (stable sort).
 */
export function byServerFallback(a: unknown, b: unknown): number;

/**
 * Feed-level check for the UI surfacing: did ANY row come back with a server
 * score? False → the feed is ranked locally (or not at all) and the UI must
 * say so.
 */
export function anyServerScore(jobs: unknown): boolean;
