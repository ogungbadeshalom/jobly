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
 * @param {(query: URLSearchParams) => void} [options.onRequest] observe the request query
 * @returns {Promise<{url: string, close: () => Promise<void>}>}
 */
export function startMockJobPond({ jobs = [], status = 200, body, onRequest } = {}) {
  const server = createServer((req, res) => {
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    if (onRequest) onRequest(query);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body ?? JSON.stringify({ q: query.get('q') ?? '', mode: 'keyword', days: 7, count: jobs.length, jobs }));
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
