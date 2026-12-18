// IPC surface for the JobPond client module.
//
// Wires the JobPond search + client-side fit scoring to the chat UI's IPC
// surface. The renderer may pass ONLY search parameters; the parsed resume
// profile lives in the main process and is injected via `deps`, so resume
// content never crosses the IPC boundary or the network.

import { runJobPondSearch } from './search-route.js';

/**
 * Register JobPond handlers on an ipcMain-like object.
 *
 * @param {{handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => void}} ipcLike
 *   node-style ipcMain.handle contract (Electron's ipcMain satisfies this)
 * @param {{
 *   jobPondBaseUrl: string,
 *   getParsedResume: () => ({title?: string, skills?: string[], summary?: string, text?: string} | null),
 *   fetchImpl?: typeof fetch,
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

  ipcLike.handle('jobpond:search', async (_event, payload) => {
    // Accept only search parameters from the renderer; ignore everything else
    // so a renderer cannot push resume text into the request.
    const params = {
      keywords: Array.isArray(payload?.keywords) ? payload.keywords : [],
      location: typeof payload?.location === 'string' ? payload.location : undefined,
      limit: typeof payload?.limit === 'number' ? payload.limit : undefined,
    };

    // Issue #243: routing lives in search-route.js — keyword flows go to
    // /pool/search (the query terms must reach the service; /pool/fresh takes
    // no query), keyword-less ranked flows keep /pool/fresh. The parsed
    // resume only re-ranks locally; it never changes the endpoint.
    return runJobPondSearch(deps.jobPondBaseUrl, params, {
      getResume: deps.getParsedResume,
      fetchImpl: deps.fetchImpl
    });
  });
}
