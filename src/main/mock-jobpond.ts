import { createServer, Server } from 'node:http';

/**
 * Built-in mock JobPond server for dev/testing without the VPS.
 * Enabled with JOBLY_JOBPOND_MOCK=1 — the main process starts it on a loopback
 * port and points the JobPond client at it. Serves fixture jobs.
 */

export const MOCK_JOBS = [
  {
    id: 'mock-1',
    title: 'Senior Software Engineer',
    company: 'Acme Corp',
    location: 'Remote',
    url: 'https://ats.example/mock-1',
    source: 'greenhouse',
    description: 'Build backend services with TypeScript, Node.js and PostgreSQL.'
  },
  {
    id: 'mock-2',
    title: 'Frontend Engineer',
    company: 'Pixel Works',
    location: 'Lagos, Nigeria',
    url: 'https://ats.example/mock-2',
    source: 'lever',
    description: 'Build beautiful UIs with React and TypeScript.'
  },
  {
    id: 'mock-3',
    title: 'Barista',
    company: 'Coffee Co',
    location: 'Lagos, Nigeria',
    url: 'https://ats.example/mock-3',
    source: 'weworkremotely',
    description: 'Make coffee and pastries.'
  }
];

export interface MockJobPond {
  url: string;
  close: () => Promise<void>;
}

export function startMockJobPond(options: { jobs?: typeof MOCK_JOBS } = {}): Promise<MockJobPond> {
  const jobs = options.jobs ?? MOCK_JOBS;
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      // naive keyword filter over title+description to feel real
      let keywords: string[] = [];
      try {
        keywords = JSON.parse(raw || '{}').keywords ?? [];
      } catch {
        keywords = [];
      }
      const lower = keywords.map((k: string) => String(k).toLowerCase());
      const filtered = lower.length
        ? jobs.filter((j) =>
            lower.some((k: string) =>
              `${j.title} ${j.description}`.toLowerCase().includes(k.split(' ')[0])
            )
          )
        : jobs;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jobs: filtered.length ? filtered : jobs }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(new Error('mock server failed to bind'));
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res()))
      });
    });
    server.on('error', reject);
  });
}
