// JobPond HTTP client.
//
// Privacy contract: requests carry ONLY whitelisted search parameters
// (keywords, location, limit; /pool/fresh also days/source). Resume text or
// any other user PII must never be passed in or sent — this module does not
// even have a parameter for it. See the full Dec 2026 contract on
// fetchFreshJobs below.

/**
 * JobPond HTTP client.
 *
 * Live contract (issue #558, probed against https://jobpond-jobly.pitchr.com.ng):
 *   GET /pool/fresh?limit=&days=&source=&applyable=1  -> { days, count, jobs: [...] }
 *     - `source` filters exactly, e.g. "stapply:workday", "greenhouse:anthropic"
 *     - `applyable=1` (issue #423) returns only direct-ATS jobs — LinkedIn
 *       login-wall listings are excluded server-side
 *     - unfiltered results are ordered by `first_seen` desc
 *     - when the daemon profile.json is set, jobs are sorted by `fit_score` desc
 *     - `fit_score` is 0–1, or null when the job is unscored
 *     - every row also carries `applyable` (0/1) and `ce_fit_score` (server
 *       cross-encoder fit 0–1, null when unscored) — issue #423
 *   GET /pool/search?q=<keywords>&limit=<n>  -> { q, mode, days, count, jobs: [...] }
 *     - keyword/semantic search; keep for keyword-driven flows
 *   POST /pool/mark  body { url, status: 'applied'|'skipped'|'expired' }
 *
 * The live pool is ~566k jobs; sources are `stapply:workday|greenhouse|icims|adp`
 * plus per-company boards. Jobs have no `id` — one is derived from `url`.
 * Company is derived from the "Company:" title prefix when the company field
 * is not usable text.
 *
 * Privacy contract: requests carry ONLY whitelisted search parameters
 * (keywords, location, limit, and for /pool/fresh: limit/days/source).
 * Resume text or any other user PII must never be passed in or sent — this
 * module does not even have a parameter for it. Server `fit_score` is a
 * ranking HINT only; the local fit-score (src/jobpond/fit-score.js) is the
 * real ranking and the privacy boundary.
 *
 * :8787 is the local mock only (see src/main/jobpond-url.ts); the live pond is
 * https://jobpond-jobly.pitchr.com.ng — HTTPS only, no plaintext fallback.
 */

/**
 * Fetch fresh jobs from /pool/fresh (Dec 2026 preferred endpoint for
 * ranked/match flows — the VPS pre-sorts by fit when a daemon profile is set).
 *
 * @param {string} baseUrl JobPond base URL, e.g. "https://jobpond-jobly.pitchr.com.ng"
 * @param {{limit?: number, days?: number, source?: string, location?: string}} [params] whitelisted search parameters only
 * @param {typeof fetch} [fetchImpl] injectable fetch (defaults to globalThis.fetch)
 * @returns {Promise<Array<{id: string, title: string, company: string, location: string, url: string, source: string, description: string, fit_score: number|null}>>}
 */
export async function fetchFreshJobs(baseUrl, params = {}, fetchImpl = globalThis.fetch) {
  // Whitelist: build the query string explicitly so nothing extra (e.g. a
  // resume field smuggled in via params) can leak into the request. `location`
  // is accepted for API compatibility but is not a VPS param, so it is dropped.
  const query = new URLSearchParams();
  if (params.limit != null) query.set('limit', String(Number(params.limit)));
  if (params.days != null) query.set('days', String(Number(params.days)));
  if (typeof params.source === 'string' && params.source.length > 0) {
    query.set('source', params.source);
  }
  // Issue #423: ask the VPS for direct-ATS jobs only (Greenhouse/Lever/Ashby/
  // …) — `applyable=1` excludes LinkedIn login-wall listings server-side, so
  // every row handed to the apply flows is actually applyable.
  query.set('applyable', '1');
  const payload = await jobPondRequest(baseUrl, '/pool/fresh', query, fetchImpl);
  return validatePage(payload.jobs, payload.contract_version, staleMetaOf(payload));
}

/**
 * Issue #112 defect 1: fetch fresh jobs source-by-source and report staged
 * progress after each one, so a minutes-long search shows "checking adp…
 * 30 jobs" instead of silence. Sources that fail are skipped (partial results
 * beat none); an empty source list falls back to one unfiltered fetch.
 *
 * @param {string} baseUrl JobPond base URL
 * @param {string[]} sources e.g. ["greenhouse:a", "stapply:adp"] (empty = no filter)
 * @param {{limit?: number, days?: number}} [params]
 * @param {(source: string|null, countSoFar: number) => void} [onProgress]
 * @param {typeof fetch} [fetchImpl]
 */
export async function fetchFreshJobsBySource(baseUrl, sources, params = {}, onProgress, fetchImpl = globalThis.fetch) {
  const list = Array.isArray(sources) ? sources.filter((s) => typeof s === 'string' && s.length > 0) : [];
  const jobs = [];
  // Issue #558: if ANY fetched page served a cached snapshot, the aggregate is
  // stale too — stale is sticky across the per-source walk, and cached_age_s
  // reports the OLDEST snapshot seen (worst case, never understate).
  let anyStale = false;
  let oldestAgeS = null;
  if (list.length === 0) {
    const fetched = await fetchFreshJobs(baseUrl, params, fetchImpl);
    onProgress?.(null, fetched.length);
    return fetched;
  }
  for (const source of list) {
    try {
      const fetched = await fetchFreshJobs(baseUrl, { ...params, source }, fetchImpl);
      if (fetched.stale === true) anyStale = true;
      if (typeof fetched.cachedAgeS === 'number' && (oldestAgeS === null || fetched.cachedAgeS > oldestAgeS)) {
        oldestAgeS = fetched.cachedAgeS;
      }
      jobs.push(...fetched);
    } catch {
      // one dead source must not kill the whole search — keep going
    }
    onProgress?.(source, jobs.length);
  }
  jobs.stale = anyStale;
  jobs.cachedAgeS = oldestAgeS;
  return jobs;
}

/**
 * Search the JobPond service for jobs (keyword/semantic search — /pool/search).
 * Prefer fetchFreshJobs for ranked/match flows.
 *
 * @param {string} baseUrl JobPond base URL
 * @param {{keywords?: string[], location?: string, limit?: number}} params search parameters only
 * @param {typeof fetch} [fetchImpl] injectable fetch (defaults to globalThis.fetch)
 * @returns {Promise<Array<{id: string, title: string, company: string, location: string, url: string, source: string, description: string}>>}
 */
export async function searchJobs(baseUrl, params = {}, fetchImpl = globalThis.fetch) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    throw new Error('searchJobs: baseUrl must be an http(s) URL');
  }

  // Whitelist: build the query string explicitly so nothing extra (e.g. a
  // resume field smuggled in via params) can leak into the request.
  const query = new URLSearchParams();
  if (Array.isArray(params.keywords) && params.keywords.length > 0) {
    query.set('q', params.keywords.map(String).join(' '));
  }
  if (params.limit != null) query.set('limit', String(Number(params.limit)));

  // Issue #423: same applyable=1 filter as /pool/fresh — keyword searches
  // must never surface a login-wall listing either.
  query.set('applyable', '1');
  const payload = await jobPondRequest(baseUrl, '/pool/search', query, fetchImpl);
  return validatePage(payload.jobs, payload.contract_version, staleMetaOf(payload));
}

/**
 * Issue #169/#160: every JobPond request carries a deadline. Without it a
 * fetch that never settles kept the search spinner alive indefinitely
 * ("Searching job feeds…" forever). The error is distinct from "no jobs
 * found" so the UI can tell the user the service took too long (retryable)
 * vs an empty result.
 *
 * Issue #293: live GET /pool/search measured 21.6s / 31.3s / 59.6s, so the
 * old shared 25s deadline always lost the race. Keyword search gets its own
 * 90s deadline; /pool/fresh keeps 25s.
 */
export const JOBPOND_FETCH_TIMEOUT_MS = 25_000;
export const JOBPOND_SEARCH_TIMEOUT_MS = 90_000;

/**
 * Issue #353: connect-phase failures (undici connect timeout, ECONNRESET
 * during TLS handshake, "fetch failed" with a connect cause) get ONE
 * automatic retry with a short backoff on GET/read paths — the Cloudflare
 * handshake to jobpond.pitchr.com.ng intermittently trips the connect
 * budget even though the server is healthy. Write paths (POST /pool/mark)
 * are deliberately excluded: a retried mark could double-submit.
 */
const JOBPOND_RETRY_BACKOFF_MS = 500;

function isConnectPhaseFailure(err) {
  if (!err) return false;
  const cause = err.cause ?? err;
  const code = cause && cause.code;
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'EPROTO') return true;
  const msg = (cause && cause.message) || err.message || '';
  return /connect|ETIMEDOUT|socket hang up|ECONNRESET/i.test(msg);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Shared GET for /pool/search and /pool/fresh. Throws on invalid baseUrl,
 * network failure, deadline exceeded, non-OK HTTP status, non-JSON body, or a
 * malformed payload.
 * @param {string} baseUrl
 * @param {'/pool/search' | '/pool/fresh'} path
 * @param {URLSearchParams} query
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<object>} the full JSON payload (e.g. { jobs, contract_version? })
 */
async function jobPondRequest(baseUrl, path, query, fetchImpl) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    throw new Error(`jobPondRequest: baseUrl must be an http(s) URL`);
  }

  const timeoutMs =
    path === '/pool/search' ? JOBPOND_SEARCH_TIMEOUT_MS : JOBPOND_FETCH_TIMEOUT_MS;
  let res;
  try {
    res = await fetchImpl(
      `${baseUrl.replace(/\/+$/, '')}${path}?${query.toString()}`,
      { signal: AbortSignal.timeout(timeoutMs) }
    );
  } catch (err) {
    // Issue #353: one automatic retry for connect-phase failures on this
    // read path (never on POST /pool/mark — double-submit risk).
    if (isConnectPhaseFailure(err)) {
      await sleep(JOBPOND_RETRY_BACKOFF_MS);
      try {
        res = await fetchImpl(
          `${baseUrl.replace(/\/+$/, '')}${path}?${query.toString()}`,
          { signal: AbortSignal.timeout(timeoutMs) }
        );
      } catch (retryErr) {
        res = null;
        const msg = retryErr && retryErr.message ? retryErr.message : String(retryErr);
        if (/aborted|timeout|timed out/i.test(msg)) {
          throw new Error(
            `JobPond request timed out — the job service took too long to answer (retryable)`
          );
        }
        throw new Error(`JobPond request failed: ${msg}`);
      }
      if (res) {
        // retry succeeded — fall through to the shared response handling
        return handleJobPondResponse(res);
      }
    }
    const msg = err && err.message ? err.message : String(err);
    if (/aborted|timeout|timed out/i.test(msg)) {
      throw new Error(
        `JobPond request timed out — the job service took too long to answer (retryable)`
      );
    }
    throw new Error(`JobPond request failed: ${msg}`);
  }

  return handleJobPondResponse(res);
}

/**
 * Shared response handling for /pool/search and /pool/fresh (issue #353: the
 * retry path reuses it, so both paths validate identically).
 * @param {Response} res
 * @returns {Promise<object>} the full JSON payload
 */
async function handleJobPondResponse(res) {
  if (!res.ok) {
    throw new Error(`JobPond responded with HTTP ${res.status}`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error('JobPond returned a non-JSON response');
  }
  if (!payload || !Array.isArray(payload.jobs)) {
    throw new Error('JobPond response is malformed: expected { jobs: [...] }');
  }
  return payload;
}

/**
 * POST /pool/mark — notify the JobPond VPS that a job was processed.
 * Dec 2026 contract: body is `{ url, status }` with status one of
 * 'applied' | 'skipped' | 'expired'. Sends
 * `Authorization: Bearer <JOBLY_POOL_MARK_TOKEN>` when the write token
 * is configured; the VPS rejects unauthenticated pool-mark writes.
 *
 * @param {string} baseUrl JobPond base URL
 * @param {{url: string, status?: 'applied'|'skipped'|'expired'}} payload mark payload (url identifies the job)
 * @param {typeof fetch} [fetchImpl] injectable fetch (defaults to globalThis.fetch)
 * @param {string} [token] write token (defaults to process.env.JOBLY_POOL_MARK_TOKEN)
 * @returns {Promise<{ok: boolean, status: number}>}
 */
export async function markPool(baseUrl, payload, fetchImpl = globalThis.fetch, token = process.env.JOBLY_POOL_MARK_TOKEN) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    throw new Error('markPool: baseUrl must be an http(s) URL');
  }
  if (!payload || typeof payload.url !== 'string' || payload.url.length === 0) {
    throw new Error('markPool: payload.url is required');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    // Issue #309: a bearer token over plain http to a non-loopback host can be
    // intercepted — refuse unless the dev explicitly opted in.
    let host = '';
    try { host = new URL(baseUrl).hostname; } catch { /* regex above already gated scheme */ }
    const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
    if (!/^https:/i.test(baseUrl) && !loopback && process.env.JOBLY_ALLOW_INSECURE_POOL !== '1') {
      throw new Error(
        `markPool: refusing to send the Authorization: Bearer token over insecure http://${host} — ` +
          `use the https base URL, or set JOBLY_ALLOW_INSECURE_POOL=1 to opt in (dev only)`,
      );
    }
    headers.Authorization = `Bearer ${token}`;
  }

  const body = JSON.stringify({
    url: payload.url,
    status: typeof payload.status === 'string' && payload.status.length > 0 ? payload.status : 'applied',
  });

  let res;
  try {
    res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/pool/mark`, {
      method: 'POST',
      headers,
      body,
    });
  } catch (err) {
    throw new Error(`JobPond pool/mark request failed: ${err && err.message ? err.message : err}`);
  }

  if (!res.ok) {
    throw new Error(`JobPond pool/mark responded with HTTP ${res.status}`);
  }
  return { ok: true, status: res.status };
}

/**
 * Security boundary (issue #25, security-1): job URLs must be http(s). The
 * apply agent loads these URLs into a window holding the user's saved site
 * logins, so file:/data:/chrome:/javascript: must never get through. Exported
 * so the apply agent can re-validate at the loadURL boundary.
 * @param {string} url
 */
export function assertHttpUrl(url) {
  if (typeof url !== 'string' || url.length === 0 || !/^https?:\/\//i.test(url)) {
    const err = new Error(`job url must be an http(s) URL, got: ${String(url).slice(0, 80)}`);
    // Security boundary flag: a dangerous SCHEME (file:/data:/javascript:/…
    // — issue #25 security-1) must REJECT the whole page, not be quarantined.
    err.urlSchemeViolation = true;
    throw err;
  }
}

/**
 * PR-E boundary tolerance (docs/control-plane-safety-design.md): validate a
 * whole page of jobs. A row that fails validation is quarantined with a
 * `contract_violation` reason (field + raw value snippet) instead of throwing
 * away the whole page — one malformed row must never kill the results.
 *
 * CONTRACT (unchanged from before PR-E): the return value IS the jobs array.
 * Callers and tests do `jobs.map(...)` directly — quarantine info rides along
 * as extra non-index properties on that array (`quarantined`, `contract_version`),
 * so the pre-PR shape is preserved exactly. `contract_version` is null when the
 * response does not carry one (optional, forward-compatible).
 *
 * SECURITY PRECEDENCE (issue #25 security-1): a non-http(s) job URL scheme is
 * a security boundary, not a tolerance case — a page containing one REJECTS
 * (throws) rather than being silently quarantined. Only genuinely malformed
 * rows (missing required string fields, non-object entries) are quarantined.
 *
 * @param {object[]} rows raw page entries
 * @param {unknown} [contractVersion] response-level contract_version if present
 * @param {{stale?: unknown, cachedAgeS?: unknown}} [meta] response-level stale
 *   flag + cache age (issue #558): a `stale:true` response served a cached
 *   snapshot during an outage — surfaced so the UI can badge it and never
 *   present stale results as live.
 * @returns {object[] & {quarantined: {reason: string, raw: string}[], contract_version: string|null, stale: boolean, cachedAgeS: number|null}}
 */
function validatePage(rows, contractVersion, meta) {
  const jobs = [];
  const quarantined = [];
  for (const row of rows) {
    try {
      jobs.push(validateJob(normalizeJob(row)));
    } catch (err) {
      // Security boundary wins: dangerous URL schemes reject the whole page.
      if (err && err.urlSchemeViolation) throw err;
      const snippet = typeof row === 'object' && row !== null ? JSON.stringify(row) : String(row);
      quarantined.push({
        reason: `contract_violation: ${err && err.message ? err.message : String(err)}`,
        raw: snippet.slice(0, 200),
      });
    }
  }
  if (quarantined.length > 0) {
    console.warn(
      `[jobpond] quarantined ${quarantined.length}/${rows.length} malformed rows`,
      quarantined.map((q) => q.reason).join('; '),
    );
  }
  // Shape contract: return the bare jobs array with quarantine data attached
  // as extra properties (invisible to array consumers, `jobs.map(...)` works).
  jobs.quarantined = quarantined;
  jobs.contract_version = typeof contractVersion === 'string' ? contractVersion : null;
  // Issue #558: stale feed surfacing — attached as extra properties on the
  // page, same pattern as quarantined/contract_version. `meta` arrives
  // pre-normalized from staleMetaOf().
  jobs.stale = meta?.stale === true;
  jobs.cachedAgeS = typeof meta?.cachedAgeS === 'number' && Number.isFinite(meta.cachedAgeS)
    ? meta.cachedAgeS
    : null;
  return jobs;
}

/**
 * Issue #558: read the response-level stale snapshot metadata. `stale:true` +
 * `cached_age_s` (seconds) mean the feed served a CACHED snapshot during an
 * outage. Garbage/absent fields normalize to a live page (stale=false, age
 * null) — stale is never inferred, only reported by the server.
 * @param {{stale?: unknown, cached_age_s?: unknown}} payload full JSON payload
 * @returns {{stale: boolean, cachedAgeS: number|null}}
 */
function staleMetaOf(payload) {
  return {
    stale: payload?.stale === true,
    cachedAgeS: typeof payload?.cached_age_s === 'number' && Number.isFinite(payload.cached_age_s)
      ? payload.cached_age_s
      : null,
  };
}

/**
 * Issue #558 §2: is this company field an HTML blob? Tags (`<p>…</p>`) and
 * entity-encoded markup (`&lt;p&gt;…&lt;/p&gt;`) both count. A plain name
 * with an ampersand ("AT&T") is NOT a blob — entities require the semicolon.
 */
function isHtmlBlob(s) {
  return /<[a-zA-Z!/]|&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/.test(s);
}

/** Strip tags + decode entities + collapse whitespace ("…<b>Acme</b>…" → "Acme"). */
function stripHtml(s) {
  return s
    // Decode the markup-carrying entities FIRST — '&lt;p&gt;' IS '<p>' —
    // then the benign ones, so an entity-encoded blob strips like a real one.
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-zA-Z]+;|&#\d+;|&#x[0-9a-fA-F]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Map a raw VPS pool entry to the jobly job shape (pre-validation).
 * @param {object} job raw /pool/fresh or /pool/search entry
 */
function normalizeJob(job) {
  if (!job || typeof job !== 'object') return job;
  // Server fit_score is a ranking hint only (0–1, null when unscored); local
  // fit-scoring is the real rank. Pass it through untouched.
  const fit_score = typeof job.fit_score === 'number' ? job.fit_score : null;
  // Issue #423: `applyable` (1 = direct-ATS row, 0 = not) and `ce_fit_score`
  // (server cross-encoder fit 0–1, null when unscored) ride along untouched
  // alongside fit_score. ce_fit_score is a FALLBACK ranking hint only — it
  // orders rows whose LOCAL fit is null and never overrides a local score
  // (the #423 owner spec, applied at the ordering call sites).
  const applyable = job.applyable === 1 ? 1 : job.applyable === 0 ? 0 : null;
  const ce_fit_score = typeof job.ce_fit_score === 'number' ? job.ce_fit_score : null;
  const rawTitle = typeof job.title === 'string' ? job.title : '';
  const title = rawTitle;
  // VPS titles look like "Company: Role" and the company field holds an HTML
  // blob (tags or entity-encoded markup), so derive a clean company name.
  // Issue #558 §2: the title prefix is the mechanism; when the title has no
  // "Company: " prefix, fall back to the blob's own stripped text so a good
  // row is not rejected by validation over markup.
  const rawCompany = typeof job.company === 'string' ? job.company : '';
  const colonIdx = rawTitle.indexOf(':');
  const derivedCompany = colonIdx > 0 ? rawTitle.slice(0, colonIdx).trim() : '';
  const company = (() => {
    const trimmed = rawCompany.trim();
    if (trimmed.length > 0 && !isHtmlBlob(trimmed)) return trimmed;
    if (derivedCompany.length > 0) return derivedCompany;
    return stripHtml(trimmed);
  })();
  // No id on the wire: derive a stable one from the job URL.
  const id =
    typeof job.url === 'string' && job.url.length > 0
      ? job.url
      : typeof job.first_seen === 'number'
        ? `pool:${job.first_seen}:${rawTitle}`
        : rawTitle;
  return {
    id,
    title,
    company,
    location: job.location,
    url: job.url,
    source: job.source,
    description: job.description,
    fit_score,
    applyable,
    ce_fit_score,
  };
}

function validateJob(job) {
  if (!job || typeof job !== 'object') {
    throw new Error('JobPond response is malformed: job entries must be objects');
  }
  // Issue #259: `source` is informational (JobPond omits or nulls it on some
  // pool entries) and is never used for URL loading, so it is tolerated like
  // location/description with an "unknown" fallback. Security-relevant fields
  // (id, title, company, url) stay strictly required; the http(s)-only URL
  // boundary below is unchanged.
  for (const field of ['id', 'title', 'company', 'url']) {
    if (typeof job[field] !== 'string' || job[field].length === 0) {
      throw new Error(`JobPond response is malformed: job missing string field "${field}"`);
    }
  }
  assertHttpUrl(job.url);
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: typeof job.location === 'string' ? job.location : '',
    url: job.url,
    source:
      typeof job.source === 'string' && job.source.length > 0 ? job.source : 'unknown',
    description: typeof job.description === 'string' ? job.description : '',
    fit_score: typeof job.fit_score === 'number' ? job.fit_score : null,
    // Issue #423: same contract as fit_score — server ranking hints, carried
    // through validation untouched (null when absent/non-numeric).
    applyable: job.applyable === 1 ? 1 : job.applyable === 0 ? 0 : null,
    ce_fit_score: typeof job.ce_fit_score === 'number' ? job.ce_fit_score : null,
  };
}
