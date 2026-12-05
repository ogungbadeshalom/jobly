import { createServer, Server, IncomingMessage, ServerResponse } from 'node:http';

/**
 * Built-in mock JobPond server for dev/testing without the VPS.
 * Enabled ONLY when JOBLY_JOBPOND_MOCK=1 is explicitly set — the normal
 * fresh-install case has no env vars at all and goes to the production VPS
 * via resolveJobPondUrl. The main process starts the mock on a loopback port
 * and points the JobPond client at it.
 *
 * It serves two things:
 *  1. POST /            — the job-search JSON API (keyword-filtered fixtures)
 *  2. GET  /ats/<id>    — a realistic Greenhouse-style application form page
 *                         for each fixture job, so the apply agent can
 *                         actually run offline (QA blocker #3: the old
 *                         `https://ats.example/...` URLs were unroutable).
 */

export interface MockJob {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  source: string;
  description: string;
}

/** Question asked on every mock form — learnable via the learning loop. */
export const MOCK_EXPERIENCE_QUESTION = 'How many years of experience do you have?';

/** Greenhouse-style application form page for one fixture job. */
export function mockAtsFormHtml(job: Pick<MockJob, 'title' | 'company' | 'location'>): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Apply — ${job.title} at ${job.company}</title></head>
<body>
  <h1>Apply for ${job.title}</h1>
  <p>${job.company} · ${job.location}</p>
  <form id="application-form" action="/ats/submit" method="post">
    <label for="first_name">First Name</label>
    <input id="first_name" name="job_application[first_name]" type="text" required />

    <label for="last_name">Last Name</label>
    <input id="last_name" name="job_application[last_name]" type="text" required />

    <label for="email">Email Address</label>
    <input id="email" name="job_application[email]" type="email" required />

    <label for="phone">Phone Number</label>
    <input id="phone" name="job_application[phone]" type="tel" />

    <label for="location">Current Location</label>
    <input id="location" name="job_application[location]" type="text" />

    <label for="question_experience">${MOCK_EXPERIENCE_QUESTION}</label>
    <input id="question_experience" name="question_experience" type="text" required />

    <label for="resume">Resume</label>
    <input id="resume" name="job_application[resume]" type="file" />

    <button type="submit">Submit Application</button>
  </form>
</body>
</html>`;
}

const BASE_JOBS: Omit<MockJob, 'url'>[] = [
  {
    id: 'mock-1',
    title: 'Senior Software Engineer',
    company: 'Acme Corp',
    location: 'Remote',
    source: 'greenhouse',
    description: 'Build backend services with TypeScript, Node.js and PostgreSQL.'
  },
  {
    id: 'mock-2',
    title: 'Frontend Engineer',
    company: 'Pixel Works',
    location: 'Lagos, Nigeria',
    source: 'lever',
    description: 'Build beautiful UIs with React and TypeScript.'
  },
  {
    id: 'mock-3',
    title: 'Barista',
    company: 'Coffee Co',
    location: 'Lagos, Nigeria',
    source: 'weworkremotely',
    description: 'Make coffee and pastries.'
  }
];

/**
 * Fixture jobs with URLs pointing at the mock server itself (bound to an
 * ephemeral loopback port, so urls are built after listen()).
 */
export function buildMockJobs(port: number): MockJob[] {
  return BASE_JOBS.map((j) => ({ ...j, url: `http://127.0.0.1:${port}/ats/${j.id}` }));
}

export interface MockJobPond {
  url: string;
  close: () => Promise<void>;
}

/**
 * v4 QA blocker F1 (default inversion): mock mode is opt-in ONLY —
 * JOBLY_JOBPOND_MOCK=1 explicitly set. No env vars at all (the fresh-install
 * case) must NOT use the mock: the production VPS default via
 * resolveJobPondUrl is the normal path. Pure so this is unit-testable.
 */
export function shouldUseMockJobPond(env: {
  JOBLY_JOBPOND_MOCK?: string;
  JOBLY_JOBPOND_URL?: string;
}): boolean {
  return env.JOBLY_JOBPOND_MOCK === '1';
}

export function startMockJobPond(): Promise<MockJobPond> {
  const server: Server = createServer((req, res) => {
    void handle(req, res);
  });

  async function respond(body: string, res: ServerResponse, type = 'application/json'): Promise<void> {
    res.writeHead(200, { 'Content-Type': type });
    res.end(body);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      // Greenhouse-style application form for the embedded agent
      const atsMatch = (req.url ?? '').match(/^\/ats\/([\w-]+)$/);
      if (req.method === 'GET' && atsMatch) {
        const job = jobs.find((j) => j.id === atsMatch[1]);
        if (!job) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('no such mock job');
          return;
        }
        await respond(mockAtsFormHtml(job), res, 'text/html; charset=utf-8');
        return;
      }
      if (req.method === 'POST' && (req.url ?? '') === '/ats/submit') {
        // The mock ATS accepts anything; the real flow pauses for human
        // review before submit is ever clicked.
        await respond(JSON.stringify({ ok: true }), res);
        return;
      }

      // Job-search JSON API (keyword filter over title+description)
      const raw = await new Promise<string>((resolveBody) => {
        let acc = '';
        req.on('data', (chunk) => {
          acc += chunk;
        });
        req.on('end', () => resolveBody(acc));
      });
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
      await respond(JSON.stringify({ jobs: filtered.length ? filtered : jobs }), res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String((err as Error).message ?? err));
    }
  }

  let jobs: MockJob[] = [];

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(new Error('mock server failed to bind'));
      jobs = buildMockJobs(addr.port);
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res()))
      });
    });
    server.on('error', reject);
  });
}
