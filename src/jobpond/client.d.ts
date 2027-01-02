export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  source: string;
  description: string;
  /** Server-side ranking hint (0–1, null when unscored). Never a substitute for local scoring. */
  fit_score: number | null;
  /**
   * Issue #423: 1 = direct-ATS row (Greenhouse/Lever/Ashby/…), 0 = not;
   * null when the server omits the field. The client always requests
   * applyable=1, so null/0 rows are forward-compatibility only.
   */
  applyable: 0 | 1 | null;
  /**
   * Issue #423: server cross-encoder fit (0–1, null when unscored).
   * FALLBACK ranking hint only — orders rows whose local fit is null; never
   * overrides a local score (owner spec).
   */
  ce_fit_score: number | null;
}
export interface SearchParams {
  keywords?: string[];
  location?: string;
  limit?: number;
}
export interface FreshParams {
  limit?: number;
  days?: number;
  /** Exact source filter, e.g. "stapply:workday", "greenhouse:anthropic". */
  source?: string;
}
export interface QuarantinedJob {
  /** e.g. "contract_violation: job missing string field \"title\"" */
  reason: string;
  /** Raw row snippet (≤200 chars) for diagnostics. */
  raw: string;
}
/**
 * PR-E: the return value IS the pre-PR jobs array, with quarantine data
 * attached as extra non-index properties (array consumers are unaffected).
 */
export interface JobPage extends Array<Job> {
  quarantined: QuarantinedJob[];
  /** Recorded when the response carries one; never required (PR-E). */
  contract_version: string | null;
  /**
   * Issue #558: true when the feed served a CACHED snapshot during an outage
   * (response `stale:true`). The UI badges it — stale results are never
   * presented as live. False unless the server says so.
   */
  stale: boolean;
  /** Response `cached_age_s` (seconds old) when stale; null otherwise. */
  cachedAgeS: number | null;
}
export function searchJobs(baseUrl: string, params?: SearchParams, fetchImpl?: typeof fetch): Promise<JobPage>;
export function fetchFreshJobs(baseUrl: string, params?: FreshParams, fetchImpl?: typeof fetch): Promise<JobPage>;
/** Issue #112 defect 1: per-source fetch with staged progress callbacks. */
export function fetchFreshJobsBySource(
  baseUrl: string,
  sources: string[],
  params?: FreshParams,
  onProgress?: (source: string | null, countSoFar: number) => void,
  fetchImpl?: typeof fetch
): Promise<Job[]>;
/** Throws unless url is a non-empty http(s) URL (issue #25 security-1). */
export function assertHttpUrl(url: string): void;
