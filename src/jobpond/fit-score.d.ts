export interface ParsedResume {
  title?: string;
  skills?: string[];
  summary?: string;
  text?: string;
}
export interface FitInfo {
  score: number;
  matchedKeywords: string[];
  reasons: string[];
}
export type SeniorityBand = 'senior' | 'junior' | 'lead' | 'mid';
export type SeniorityMatchResult = 'match' | 'stretch' | 'step-down' | 'unknown';
export function scoreJob(resume: ParsedResume | null, job: Partial<Job> & { title: string; description?: string }): FitInfo;
export function rankJobs(resume: ParsedResume | null, jobs: (Partial<Job> & { title: string })[]): (Partial<Job> & { title: string; fit: FitInfo | null })[];
/** Issue #420: query-term relevance (title overlap weighted highest); null when the query has no usable tokens. */
export function queryRelevanceScore(queryTerms: string[] | string, job: { title?: string; company?: string; description?: string }): number | null;
/** Issue #420: presentation order for keyword searches — query relevance primary, resume fit breaks ties. */
export function rankJobsByQuery(queryTerms: string[] | string, jobs: unknown[]): Array<Record<string, unknown> & { queryRelevance: number | null }>;
export function resumeKeywords(resume: ParsedResume): string[];
export function extractKeywords(text: string): string[];
export function seniorityBand(text: string): SeniorityBand;
export function seniorityMatch(parsedResume: ParsedResume | null, job: { title: string }): SeniorityMatchResult;
