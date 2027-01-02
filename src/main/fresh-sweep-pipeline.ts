/**
 * Issue #273: the fresh-match sweep pipeline — "find me NEW matches".
 *
 * Fetches the recent pool (GET /pool/fresh with a small days window — the
 * sweep is keyword-less by definition; PR #243's contract keeps /pool/search
 * for keyword flows), scores every job against the locally parsed resume
 * (fit-score.js — nothing leaves the device), diffs against the seen-store,
 * and returns a PRESENTATION-ONLY result:
 *
 *   - the result is rendered in the Jobs panel for triage (with scores)
 *   - it is NEVER auto-enqueued and NEVER starts a run (act-or-ask)
 *
 * index.ts wires: the seen-store (JSON file in userData via seen-store.ts),
 * the resume (getParsedResumeLite), and 'jobs:results'-shaped broadcast.
 */

import { fetchFreshJobs } from '../jobpond/client.js';
import { rankJobs } from '../jobpond/fit-score.js';
import { splitNewAndSeen } from './fresh-matches';

export interface ParsedResumeLite {
  title?: string;
  skills?: string[];
  summary?: string;
  text?: string;
}

export interface FreshSweepResult {
  /** Scored, never-before-seen jobs, best-fit first. Presentation only. */
  jobs: unknown[];
  /** Count of fetched jobs skipped because an earlier sweep showed them. */
  seenSkipped: number;
  /** All fetched ids (fresh + seen) — the caller merges into the seen-store. */
  allIds: string[];
  error?: string;
  noResume?: boolean;
  /**
   * Issue #558: true when the feed served a CACHED snapshot during an outage.
   * The UI badges it ("stale feed") — stale results are never presented as live.
   */
  stale?: boolean;
  /** Response `cached_age_s` (seconds old) when stale; null otherwise. */
  cachedAgeS?: number | null;
}

/** Sweep window: jobs added in the last N days (JobPond's own default). */
export const FRESH_SWEEP_DAYS = 7;

/**
 * Issue #423: the server's ce_fit_score (0-1) is the ordering FALLBACK for
 * rows whose local fit is null (the no-resume case). Stable sort: rows with
 * a ce score order by ce desc; rows without one keep arrival order after
 * them. When a local fit exists the local score wins — this helper only
 * pre-orders the array, and rankJobs' stable sort makes ce the tiebreak
 * between equal local scores; ce never overrides a local score.
 */
const ceOrderKey = (job: { ce_fit_score?: unknown }): number =>
  typeof job.ce_fit_score === 'number' ? job.ce_fit_score : -1;
const byCeFallback = (a: { ce_fit_score?: unknown }, b: { ce_fit_score?: unknown }): number =>
  ceOrderKey(b) - ceOrderKey(a);

export interface FreshSweepDeps {
  baseUrl: string;
  resume: ParsedResumeLite | null;
  seenIds: string[];
  fetchImpl?: typeof fetch;
}

export async function runFreshMatchSweep(deps: FreshSweepDeps): Promise<FreshSweepResult> {
  const { baseUrl, resume, seenIds } = deps;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  let fetched;
  try {
    fetched = await fetchFreshJobs(baseUrl, { days: FRESH_SWEEP_DAYS, limit: 50 }, fetchImpl);
  } catch (err) {
    return { jobs: [], seenSkipped: 0, allIds: [], error: err instanceof Error ? err.message : String(err) };
  }
  // PR-E: fetchFreshJobs returns the bare jobs array (pre-PR shape) with
  // quarantined/contract_version attached as extra non-breaking properties;
  // the sweep consumes the valid jobs (quarantined rows are warn-logged upstream).
  const jobs = fetched as unknown[];
  // Issue #558: the feed's stale snapshot flag rides through so the UI can
  // badge a cached feed — never present stale results as live.
  const stale = (fetched as { stale?: boolean }).stale === true;
  const cachedAgeS = typeof (fetched as { cachedAgeS?: unknown }).cachedAgeS === 'number'
    ? ((fetched as { cachedAgeS: number }).cachedAgeS)
    : null;

  const { fresh, seen } = splitNewAndSeen(jobs, seenIds);
  const allIds = jobs.map((j) => String((j as { id?: unknown }).id ?? '')).filter(Boolean);

  if (!resume) {
    // No resume: present unscored (fit: null) — same contract as search-route.
    // Issue #423: with no local fit the server's ce_fit_score orders the
    // sweep results (instead of arrival order).
    return {
      jobs: fresh.map((j) => ({ ...j, fit: null })).sort(byCeFallback),
      seenSkipped: seen.length,
      allIds,
      noResume: true,
      stale,
      cachedAgeS
    };
  }

  // Issue #423: pre-order by ce so the STABLE local ranking breaks ties
  // between equal local scores with the server's cross-encoder fit — local
  // always wins; ce never overrides a local score.
  const ranked = rankJobs(resume, fresh.map((j) => ({ ...j, fit: undefined })).sort(byCeFallback) as never);
  return { jobs: ranked, seenSkipped: seen.length, allIds, stale, cachedAgeS };
}
