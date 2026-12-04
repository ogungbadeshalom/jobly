// JobPond HTTP client.
//
// Privacy contract: the search request carries ONLY search parameters
// (keywords, location, limit). Resume text or any other user PII must never
// be passed in or sent — this module does not even have a parameter for it.

/**
 * Search the JobPond service for jobs.
 *
 * @param {string} baseUrl JobPond base URL, e.g. "https://jobpond.example.com"
 * @param {{keywords?: string[], location?: string, limit?: number}} params search parameters only
 * @param {typeof fetch} [fetchImpl] injectable fetch (defaults to globalThis.fetch)
 * @returns {Promise<Array<{id: string, title: string, company: string, location: string, url: string, source: string, description: string}>>}
 */
export async function searchJobs(baseUrl, params = {}, fetchImpl = globalThis.fetch) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    throw new Error('searchJobs: baseUrl must be an http(s) URL');
  }

  // Whitelist: build the request body explicitly so nothing extra (e.g. a
  // resume field smuggled in via params) can leak into the request.
  const body = {};
  if (Array.isArray(params.keywords)) body.keywords = params.keywords.map(String);
  if (params.location != null) body.location = String(params.location);
  if (params.limit != null) body.limit = Number(params.limit);

  let res;
  try {
    res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/jobs/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`JobPond request failed: ${err && err.message ? err.message : err}`);
  }

  if (!res.ok) {
    throw new Error(`JobPond responded with HTTP ${res.status}`);
  }

  let payload;
  try {
    payload = await res.json();
  } catch (err) {
    throw new Error('JobPond returned a non-JSON response');
  }

  if (!payload || !Array.isArray(payload.jobs)) {
    throw new Error('JobPond response is malformed: expected { jobs: [...] }');
  }

  return payload.jobs.map(validateJob);
}

function validateJob(job) {
  if (!job || typeof job !== 'object') {
    throw new Error('JobPond response is malformed: job entries must be objects');
  }
  for (const field of ['id', 'title', 'company', 'url', 'source']) {
    if (typeof job[field] !== 'string' || job[field].length === 0) {
      throw new Error(`JobPond response is malformed: job missing string field "${field}"`);
    }
  }
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: typeof job.location === 'string' ? job.location : '',
    url: job.url,
    source: job.source,
    description: typeof job.description === 'string' ? job.description : '',
  };
}
