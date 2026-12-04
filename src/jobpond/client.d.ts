export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  source: string;
  description: string;
}
export interface SearchParams {
  keywords?: string[];
  location?: string;
  limit?: number;
}
export function searchJobs(baseUrl: string, params?: SearchParams, fetchImpl?: typeof fetch): Promise<Job[]>;
