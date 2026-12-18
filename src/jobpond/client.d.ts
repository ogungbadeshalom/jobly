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
export function searchJobs(baseUrl: string, params?: SearchParams, fetchImpl?: typeof fetch): Promise<Job[]>;
export function fetchFreshJobs(baseUrl: string, params?: FreshParams, fetchImpl?: typeof fetch): Promise<Job[]>;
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
