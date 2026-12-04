import { createServer } from 'node:http';

/**
 * Start a mock JobPond HTTP server for tests.
 *
 * @param {object} options
 * @param {Array} options.jobs jobs to return
 * @param {number} [options.status=200] response status
 * @param {string} [options.body] raw response body override
 * @param {(body: object) => void} [options.onRequest] observe the parsed request body
 * @returns {Promise<{url: string, close: () => Promise<void>}>}
 */
export function startMockJobPond({ jobs = [], status = 200, body, onRequest } = {}) {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (onRequest) {
        try { onRequest(JSON.parse(raw)); } catch { onRequest({}); }
      }
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body ?? JSON.stringify({ jobs }));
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
