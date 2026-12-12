import { createServer } from 'node:http';

/**
 * Start a mock JobPond HTTP server for tests.
 *
 * Mimics the real JobPond VPS route map (probed 2026-12-06):
 *   GET /pool/search?q=<keywords>&limit=<n>  -> { q, mode, days, count, jobs }
 *
 * @param {object} options
 * @param {Array} options.jobs jobs to return (VPS-shaped entries are fine)
 * @param {number} [options.status=200] response status
 * @param {string} [options.body] raw response body override
 * @param {(query: URLSearchParams, path: string, rawBody: string) => void} [options.onRequest] observe the request
 * @returns {Promise<{url: string, close: () => Promise<void>}>}
 */
export function startMockJobPond({ jobs = [], status = 200, body, onRequest } = {}) {
  const server = createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://localhost');
    let rawBody = '';
    req.on('data', (chunk) => { rawBody += chunk; });
    req.on('end', () => {
      if (onRequest) onRequest(parsed.searchParams, parsed.pathname, rawBody);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body ?? JSON.stringify({ q: parsed.searchParams.get('q') ?? '', mode: 'keyword', days: 7, count: jobs.length, jobs }));
    });
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((res) => server.close(res)),
      });
    });
    server.on('error', reject);
  });
}
