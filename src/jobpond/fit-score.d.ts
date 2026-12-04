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
export function scoreJob(resume: ParsedResume, job: Partial<Job> & { title: string; description?: string }): FitInfo;
export function rankJobs(resume: ParsedResume | null, jobs: (Partial<Job> & { title: string })[]): (Partial<Job> & { title: string; fit: FitInfo | null })[];
export function resumeKeywords(resume: ParsedResume): string[];
export function extractKeywords(text: string): string[];
