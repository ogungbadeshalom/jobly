// IPC surface for the JobPond client module.
//
// Wires the JobPond search + client-side fit scoring to the chat UI's IPC
// surface. The renderer may pass ONLY search parameters; the parsed resume
// profile lives in the main process and is injected via `deps`, so resume
// content never crosses the IPC boundary or the network.

import { searchJobs as searchJobsImpl, fetchFreshJobs as fetchFreshJobsImpl } from './client.js';
import { rankJobs as rankJobsImpl } from './fit-score.js';

/**
 * Register JobPond handlers on an ipcMain-like object.
 *
 * @param {{handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => void}} ipcLike
 *   node-style ipcMain.handle contract (Electron's ipcMain satisfies this)
 * @param {{
 *   jobPondBaseUrl: string,
 *   getParsedResume: () => ({title?: string, skills?: string[], summary?: string, text?: string} | null),
 *   searchJobs?: typeof import('./client.js').searchJobs,
 *   fetchFreshJobs?: typeof import('./client.js').fetchFreshJobs,
 *   rankJobs?: typeof import('./fit-score.js').rankJobs,
 * }} deps
 */
export function registerJobPondHandlers(ipcLike, deps) {
  if (!ipcLike || typeof ipcLike.handle !== 'function') {
    throw new Error('registerJobPondHandlers: ipcLike.handle is required');
  }
  if (typeof deps?.jobPondBaseUrl !== 'string' || deps.jobPondBaseUrl.length === 0) {
    throw new Error('registerJobPondHandlers: deps.jobPondBaseUrl is required');
  }
  if (typeof deps?.getParsedResume !== 'function') {
    throw new Error('registerJobPondHandlers: deps.getParsedResume is required');
  }

  const searchJobs = deps.searchJobs ?? searchJobsImpl;
  const fetchFreshJobs = deps.fetchFreshJobs ?? fetchFreshJobsImpl;
  const rankJobs = deps.rankJobs ?? rankJobsImpl;

  ipcLike.handle('jobpond:search', async (_event, payload) => {
    // Accept only search parameters from the renderer; ignore everything else
    // so a renderer cannot push resume text into the request.
    const params = {
      keywords: Array.isArray(payload?.keywords) ? payload.keywords : [],
      location: typeof payload?.location === 'string' ? payload.location : undefined,
      limit: typeof payload?.limit === 'number' ? payload.limit : undefined,
    };

    // Dec 2026 contract: ranked flows (a parsed resume exists) prefer
    // GET /pool/fresh — the VPS pre-sorts by fit_score/first_seen and local
    // rankJobs re-scores against the resume (server fit_score is a hint only).
    // Keyword flows keep GET /pool/search.
    const parsedResume = deps.getParsedResume();
    const jobs = parsedResume
      ? await fetchFreshJobs(deps.jobPondBaseUrl, { limit: params.limit ?? 50 })
      : await searchJobs(deps.jobPondBaseUrl, params);

    if (!parsedResume) {
      // No resume parsed yet: return jobs unscored rather than failing.
      return { jobs: jobs.map((job) => ({ ...job, fit: null })) };
    }

    return { jobs: rankJobs(parsedResume, jobs) };
  });
}
