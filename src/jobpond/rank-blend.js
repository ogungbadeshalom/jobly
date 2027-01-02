// Issue #558 §2 — the ranker blend (People2JobRanker scores as a PRIMARY
// ranking signal, not decoration).
//
// Every JobPond row carries a server cross-encoder fit (0-1, computed at
// ingest against the pond profile). The local resume scorer (fit-score.js)
// produces 0-100. The owner's blend, applied wherever rows are ordered:
//
//     final = 0.6 * local + 0.4 * fit_score   (when both exist)
//
// Rows with only one score rank by the score they have, on the common 0-1
// scale (local/100). Ties are broken by the SERVER score ("server score wins
// ties"), then by arrival order (every sort using this comparator is stable).
// A row with neither score sorts as 0 — last, in arrival order.
//
// This supersedes the #423 owner fallback spec ("local always wins, ce only
// breaks ties between equal local scores") — #558 §2 is explicit: the server
// fit is a primary ranking signal, blended, not a decoration.

/** The blend weights (the owner's suggested 0.6/0.4 split). */
export const BLEND_LOCAL_WEIGHT = 0.6;
export const BLEND_SERVER_WEIGHT = 0.4;

/**
 * The server cross-encoder fit of a row (0-1), or null when unscored.
 * Reads every field the server score rides on:
 *  - `fit_score` (the pond's primary hint) / `ce_fit_score` (the fallback
 *    hint) — snake_case, as JobPond sends them and client.js normalizes them;
 *  - `ceFitScore` — camelCase, the queue/approval row shape (where `fitScore`
 *    is the LOCAL 0-100 score, never the server's).
 */
export function serverScoreOf(job) {
  if (!job || typeof job !== 'object') return null;
  for (const key of ['fit_score', 'ce_fit_score', 'ceFitScore']) {
    const v = job[key];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

/**
 * The local resume fit of a row (0-100), or null when unscored. Reads the
 * displayed-row shape (`fit.score`, from rankJobs) and the queue-row shape
 * (`fitScore`, from the approvals/queue stores).
 */
export function localScoreOf(job) {
  if (!job || typeof job !== 'object') return null;
  const fit = job.fit;
  const v =
    fit && typeof fit === 'object' && typeof fit.score === 'number'
      ? fit.score
      : job.fitScore;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * The blended rank key on a common 0-1 scale.
 *  - both exist → 0.6*(local/100) + 0.4*server;
 *  - one-sided → the score's own WEIGHTED contribution (local only →
 *    0.6*(local/100); server only → 0.4*server): each signal counts within
 *    its weight whether or not the other exists, so a max server-only row
 *    (0.4) never jumps a strong locally-scored row (up to 0.6) — the #423
 *    intuition survives inside the blend;
 *  - neither → 0.
 * @param {number|null} localScore 0-100 (null when unscored)
 * @param {number|null} serverScore 0-1 (null when unscored)
 * @returns {number} 0-1
 */
export function blendKey(localScore, serverScore) {
  const local =
    typeof localScore === 'number' && Number.isFinite(localScore)
      ? Math.max(0, Math.min(100, localScore)) / 100
      : null;
  const server =
    typeof serverScore === 'number' && Number.isFinite(serverScore) ? serverScore : null;
  if (local !== null && server !== null) {
    return BLEND_LOCAL_WEIGHT * local + BLEND_SERVER_WEIGHT * server;
  }
  if (local !== null) return BLEND_LOCAL_WEIGHT * local;
  if (server !== null) return BLEND_SERVER_WEIGHT * server;
  return 0;
}

/** The blended rank key of a whole row (reads both score shapes). */
export function jobBlendKey(job) {
  return blendKey(localScoreOf(job), serverScoreOf(job));
}

/**
 * The blend comparator (descending). Ties → the higher SERVER score first
 * ("server score wins ties"); remaining ties → 0 so the host sort keeps
 * arrival order (stable).
 */
export function compareByBlend(a, b) {
  const ka = jobBlendKey(a);
  const kb = jobBlendKey(b);
  if (ka !== kb) return kb - ka;
  const sa = serverScoreOf(a);
  const sb = serverScoreOf(b);
  if (sa !== null && sb !== null && sa !== sb) return sb - sa;
  return 0;
}

/**
 * The no-resume fallback comparator (descending by the server score only —
 * there is no local fit to blend). Rows without a server score keep arrival
 * order after the scored ones (stable sort).
 */
export function byServerFallback(a, b) {
  const sa = serverScoreOf(a);
  const sb = serverScoreOf(b);
  if (sa !== null || sb !== null) {
    if (sa === null) return 1;
    if (sb === null) return -1;
    if (sa !== sb) return sb - sa;
  }
  return 0;
}

/**
 * Feed-level check for the UI surfacing: did ANY row come back with a server
 * score? A feed that returns no scores is ranked locally (or not at all) —
 * the UI must say so, never silently present unranked results as ranked.
 * @param {unknown[]} jobs
 * @returns {boolean}
 */
export function anyServerScore(jobs) {
  if (!Array.isArray(jobs)) return false;
  return jobs.some((j) => serverScoreOf(j) !== null);
}
