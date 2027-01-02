// Shared JobPond search routing (issue #243).
//
// One function decides HOW a search reaches the network, so every call site
// (the chat pipeline in src/main/index.ts and the jobpond:search IPC handler
// in src/jobpond/ipc.js) behaves the same:
//
//   - keywords from the user's message  → GET /pool/search?q=<terms>
//     (/pool/fresh accepts NO query parameter — fetching it for a keyword
//     query is what made every query return the same cached ~200 jobs), then
//     re-ranked against the locally parsed resume.
//   - no keywords (broad "find me jobs") → the ranked /pool/fresh flow,
//     source-by-source with staged progress (issue #112 defect 1).
//
// Privacy contract unchanged: only whitelisted search parameters (keywords,
// limit) reach the network; resume content never leaves the device.

/** The ATS sources the ranked fresh flow walks, in order. */
export const SEARCH_SOURCES = [
  'stapply:workday',
  'stapply:greenhouse',
  'stapply:icims',
  'stapply:adp'
];

/**
 * Issue #423: the server's ce_fit_score (0-1) is the ordering FALLBACK for
 * rows whose local fit is null (the no-resume case). Stable sort: rows with
 * a ce score order by ce desc; rows without one keep arrival order after
 * them. When a local fit exists the local score wins — this helper only
 * pre-orders the array, and every downstream sort (rankJobs /
 * rankJobsByQuery) is stable, so ce merely breaks ties between equal local
 * scores and never overrides a local score.
 */
const ceOrderKey = (job) => (typeof job.ce_fit_score === 'number' ? job.ce_fit_score : -1);
const byCeFallback = (a, b) => ceOrderKey(b) - ceOrderKey(a);

/**
 * Route a job search to the right JobPond endpoint and rank the result.
 *
 * @param {string} baseUrl JobPond base URL
 * @param {{keywords?: string[], limit?: number}} params whitelisted search parameters
 * @param {{
 *   getResume: () => ({title?: string, skills?: string[], summary?: string, text?: string} | null),
 *   fetchImpl?: typeof fetch,
 *   onProgress?: (source: string|null, countSoFar: number) => void,
 * }} deps
 * @returns {Promise<{jobs: unknown[]}>}
 */
export async function runJobPondSearch(baseUrl, params = {}, deps) {
  const { searchJobs, fetchFreshJobs, fetchFreshJobsBySource } = await import('./client.js');
  const { rankJobs, rankJobsByQuery } = await import('./fit-score.js');
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const parsedResume = deps.getResume();
  const keywords = Array.isArray(params.keywords)
    ? params.keywords.filter((k) => typeof k === 'string' && k.trim().length > 0)
    : [];

  let jobs;
  if (keywords.length > 0) {
    // Issue #243: the query's terms must reach the service. /pool/fresh takes
    // no query, so keyword flows use /pool/search — with or without a parsed
    // resume (the resume only re-ranks locally afterwards).
    jobs = await searchJobs(baseUrl, { keywords, limit: params.limit }, fetchImpl);
  } else if (parsedResume != null) {
    // Issue #112 defect 1: fetch source-by-source with progress so the chat
    // can narrate ("checking adp… 30 jobs so far") during the wait.
    jobs = await fetchFreshJobsBySource(
      baseUrl,
      SEARCH_SOURCES,
      { limit: params.limit ?? 50 },
      deps.onProgress,
      fetchImpl
    );
  } else {
    jobs = await fetchFreshJobs(baseUrl, { limit: params.limit ?? 50 }, fetchImpl);
  }

  // PR-E: quarantine info rides along on the jobs array as extra properties
  // (warn-logged in client.js); the UI can surface it later. The returned
  // object keeps the pre-PR `{ jobs }` shape callers consume.
  const quarantined = jobs.quarantined ?? [];
  const contract_version = jobs.contract_version ?? null;
  // Issue #558: the feed's stale snapshot flag rides through so the UI can
  // badge a cached feed ("stale feed") — never present stale results as live.
  const stale = jobs.stale === true;
  const cachedAgeS = typeof jobs.cachedAgeS === 'number' ? jobs.cachedAgeS : null;
  // Issue #420: a keyword search is about THE QUERY, not only the resume.
  // After the resume re-rank, the displayed order is re-sorted so the query's
  // own terms (title/role token overlap weighted highest) are the primary
  // key; the resume fit breaks ties. Keyword-less flows keep pure best-fit.
  const queryTerms = keywords.map((k) => k.trim()).filter((k) => k.length > 0);
  const byQuery = queryTerms.length > 0;
  if (!parsedResume) {
    // No resume parsed yet: return jobs unscored rather than failing.
    // Issue #423: with no local fit the server's ce_fit_score orders the
    // results (instead of arrival order). rankJobsByQuery stays the primary
    // key for keyword searches and sorts stably, so the ce order survives
    // within equal query relevance.
    const unscored = jobs.map((job) => ({ ...job, fit: null })).sort(byCeFallback);
    return {
      jobs: byQuery ? rankJobsByQuery(queryTerms, unscored) : unscored,
      quarantined, contract_version, stale, cachedAgeS
    };
  }
  // Issue #423: pre-order by ce so the STABLE local ranking breaks ties
  // between equal local scores with the server's cross-encoder fit — local
  // always wins; ce never overrides a local score.
  const ranked = rankJobs(parsedResume, [...jobs].sort(byCeFallback));
  return {
    jobs: byQuery ? rankJobsByQuery(queryTerms, ranked) : ranked,
    quarantined, contract_version, stale, cachedAgeS
  };
}
