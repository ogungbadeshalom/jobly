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
import { byServerFallback, anyServerScore } from '../jobpond/rank-blend.js';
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
  /**
   * Issue #558 §2: did the feed carry ANY server cross-encoder score? false →
   * these rows are ranked locally (or not at all) — the UI must surface that,
   * never silently present unranked results as ranked.
   */
  serverScored?: boolean;
}

/** Sweep window: jobs added in the last N days (JobPond's own default). */
export const FRESH_SWEEP_DAYS = 7;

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
  // Issue #558 §2: did the feed carry ANY server score? false → the UI must
  // surface that these rows are ranked locally (or not at all).
  const serverScored = anyServerScore(jobs);

  const { fresh, seen } = splitNewAndSeen(jobs, seenIds);
  const allIds = jobs.map((j) => String((j as { id?: unknown }).id ?? '')).filter(Boolean);

  if (!resume) {
    // No resume: present unscored (fit: null) — same contract as search-route.
    // Issue #558 §2 (supersedes #423): with no local fit the SERVER score
    // orders the sweep results — fit_score primary, ce_fit_score fallback.
    return {
      jobs: fresh.map((j) => ({ ...j, fit: null })).sort(byServerFallback),
      seenSkipped: seen.length,
      allIds,
      noResume: true,
      stale,
      cachedAgeS,
      serverScored
    };
  }

  // Issue #558 §2: rankJobs orders by the ranker BLEND (server score wins
  // ties); the server-score pre-order below only keeps the #423-era tie
  // behavior for rows the blend itself ties.
  const ranked = rankJobs(resume, fresh.map((j) => ({ ...j, fit: undefined })).sort(byServerFallback) as never);
  return { jobs: ranked, seenSkipped: seen.length, allIds, stale, cachedAgeS, serverScored };
}
