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
export function resumeKeywords(resume: ParsedResume): string[];
export function extractKeywords(text: string): string[];
export function seniorityBand(text: string): SeniorityBand;
export function seniorityMatch(parsedResume: ParsedResume | null, job: { title: string }): SeniorityMatchResult;
