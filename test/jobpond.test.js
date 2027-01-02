import test from 'node:test';
import assert from 'node:assert/strict';

import { searchJobs, fetchFreshJobs, markPool } from '../src/jobpond/client.js';
import { scoreJob, rankJobs, resumeKeywords } from '../src/jobpond/fit-score.js';
import { registerJobPondHandlers } from '../src/jobpond/ipc.js';
import { startMockJobPond } from './mock-jobpond.js';

const JOBS = [
  {
    id: 'j1', title: 'Senior Software Engineer', company: 'Acme',
    location: 'Remote', url: 'https://ats.example/j1', source: 'greenhouse',
    description: 'Build backend services with TypeScript, Node.js and PostgreSQL.',
  },
  {
    id: 'j2', title: 'Barista', company: 'Coffee Co',
    location: 'Lagos', url: 'https://ats.example/j2', source: 'lever',
    description: 'Make coffee and pastries.',
  },
];

test('searchJobs GETs /pool/search with only search parameters (privacy)', async () => {
  const queries = [];
  const mock = await startMockJobPond({
    jobs: JOBS,
    onRequest: (query) => queries.push(query),
  });
  try {
    // Simulate a caller accidentally including resume-derived fields.
    await searchJobs(mock.url, {
      keywords: ['software', 'engineer'],
      location: 'Remote',
      limit: 20,
      resumeText: 'SECRET RESUME CONTENT',
      summary: 'SECRET',
    });
    assert.equal(queries.length, 1);
    assert.equal(queries[0].get('q'), 'software engineer');
    assert.equal(queries[0].get('limit'), '20');
    const raw = queries[0].toString();
    assert.ok(!raw.includes('SECRET'), 'resume content must never reach the request');
    assert.ok(!raw.includes('location'), 'location is not a VPS search param');
  } finally {
    await mock.close();
  }
});

test('searchJobs returns validated jobs from the mock server', async () => {
  const mock = await startMockJobPond({ jobs: JOBS });
  try {
    const jobs = await searchJobs(mock.url, { keywords: ['engineer'] });
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].id, 'https://ats.example/j1');
    assert.equal(jobs[0].source, 'greenhouse');
    assert.equal(jobs[0].description, JOBS[0].description);
  } finally {
    await mock.close();
  }
});

test('searchJobs normalizes real VPS pool entries (no id, HTML company, "Company: Role" title)', async () => {
  // Verbatim shape from GET http://167.233.41.251:3120/pool/search (2026-12-06).
  const vpsJobs = [
    {
      url: 'https://weworkremotely.com/remote-jobs/bybit-vip-relationship-manager-korea',
      company: '<p> <strong>Headquarters:</strong> South Korea - Remote </p>',
      title: 'Bybit: VIP Relationship Manager, Korea',
      location: 'Remote',
      source: 'wwr',
      description: 'About the role...',
      first_seen: 1796497977150,
      status: 'fresh',
      score: 0.5,
    },
  ];
  const mock = await startMockJobPond({ jobs: vpsJobs });
  try {
    const jobs = await searchJobs(mock.url, { keywords: ['software engineer'] });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].id, vpsJobs[0].url, 'id must be derived from the URL');
    assert.equal(jobs[0].company, 'Bybit', 'company must be derived from the "Company:" title prefix');
    assert.equal(jobs[0].title, 'Bybit: VIP Relationship Manager, Korea');
    assert.equal(jobs[0].url, vpsJobs[0].url);
    assert.equal(jobs[0].source, 'wwr');
    assert.ok(!jobs[0].company.includes('<'), 'HTML blob must not leak into company');
  } finally {
    await mock.close();
  }
});

test('searchJobs throws on HTTP error', async () => {
  const mock = await startMockJobPond({ status: 500, body: '{}' });
  try {
    await assert.rejects(() => searchJobs(mock.url, {}), /HTTP 500/);
  } finally {
    await mock.close();
  }
});

test('searchJobs throws on malformed responses', async () => {
  const badJson = await startMockJobPond({ body: 'not json' });
  try {
    await assert.rejects(() => searchJobs(badJson.url, {}), /non-JSON/);
  } finally {
    await badJson.close();
  }

  const wrongShape = await startMockJobPond({ body: '{"results": []}' });
  try {
    await assert.rejects(() => searchJobs(wrongShape.url, {}), /malformed/);
  } finally {
    await wrongShape.close();
  }

  const missingField = await startMockJobPond({
    // VPS-shaped entry minus its title (id is derived from url, so url only).
    body: JSON.stringify({ jobs: [{ url: 'https://x.example/a' }] }),
  });
  try {
    // PR-E: a bad row is quarantined with a reason, not a page-killing error.
    const result = await searchJobs(missingField.url, {});
    assert.equal(result.length, 0);
    assert.equal(result.quarantined.length, 1);
    assert.match(result.quarantined[0].reason, /missing string field "title"/);
  } finally {
    await missingField.close();
  }
});

test('fetchFreshJobs GETs /pool/fresh with only whitelisted params (privacy)', async () => {
  const queries = [];
  const mock = await startMockJobPond({
    jobs: JOBS,
    onRequest: (query, path) => queries.push({ query, path }),
  });
  try {
    await fetchFreshJobs(mock.url, {
      limit: 20,
      days: 7,
      source: 'stapply:workday',
      resumeText: 'SECRET RESUME CONTENT',
    });
    assert.equal(queries.length, 1);
    assert.equal(queries[0].path, '/pool/fresh');
    assert.equal(queries[0].query.get('limit'), '20');
    assert.equal(queries[0].query.get('days'), '7');
    assert.equal(queries[0].query.get('source'), 'stapply:workday');
    const raw = queries[0].query.toString();
    assert.ok(!raw.includes('SECRET'), 'resume content must never reach the request');
    assert.ok(!raw.includes('q'), 'fresh has no keyword param — keywords are scored locally');
  } finally {
    await mock.close();
  }
});

test('fetchFreshJobs passes fit_score through (Dec 2026 contract)', async () => {
  const vpsJobs = [
    {
      url: 'https://mercy.wd1.myworkdayjobs.com/mercycareers/job/x',
      company: 'Mercy',
      title: 'Nurse Practitioner',
      location: 'St Louis',
      source: 'stapply:workday',
      description: 'Care.',
      first_seen: 1797027468879,
      status: 'fresh',
      fit_score: 0.87,
    },
    {
      url: 'https://example.com/job/unscored',
      company: 'Acme',
      title: 'Engineer',
      location: 'Remote',
      source: 'stapply:greenhouse',
      description: 'Build.',
      first_seen: 1797027468880,
      status: 'fresh',
      fit_score: null,
    },
  ];
  const mock = await startMockJobPond({ jobs: vpsJobs });
  try {
    const jobs = await fetchFreshJobs(mock.url, {});
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].fit_score, 0.87);
    assert.equal(jobs[1].fit_score, null, 'unscored jobs must stay null, not 0');
  } finally {
    await mock.close();
  }
});

test('searchJobs accepts jobs with missing, null, or empty source (issue #259)', async () => {
  // Real VPS shape: JobPond omits `source` (or sends null/'') on pool entries.
  // It is informational only — never used for URL loading — so the validator
  // must tolerate it with an "unknown" fallback, like location/description.
  const vpsJobs = [
    {
      url: 'https://ats.example/no-source',
      company: 'Acme',
      title: 'Backend Engineer',
      location: 'Remote',
      description: 'Build things.',
    },
    {
      url: 'https://ats.example/null-source',
      company: 'Beta',
      title: 'Platform Engineer',
      location: 'Remote',
      source: null,
      description: 'Build things.',
    },
    {
      url: 'https://ats.example/empty-source',
      company: 'Gamma',
      title: 'DevOps Engineer',
      location: 'Remote',
      source: '',
      description: 'Ship things.',
    },
  ];
  const mock = await startMockJobPond({ jobs: vpsJobs });
  try {
    const jobs = await searchJobs(mock.url, {});
    assert.equal(jobs.length, 3, 'missing/null/empty source must not reject the job');
    for (const job of jobs) {
      assert.equal(job.source, 'unknown', 'source must fall back to "unknown"');
    }
  } finally {
    await mock.close();
  }

  // Security-relevant fields stay strictly required — but per PR-E the row is
  // quarantined with a reason instead of taking down the page.
  const strict = await startMockJobPond({
    body: JSON.stringify({ jobs: [{ url: 'https://x.example/a', source: 'greenhouse' }] }),
  });
  try {
    const result = await searchJobs(strict.url, {});
    assert.equal(result.length, 0);
    assert.equal(result.quarantined.length, 1);
    assert.match(result.quarantined[0].reason, /missing string field "title"/);
  } finally {
    await strict.close();
  }

  // /pool/fresh shares the same validator.
  const fresh = await startMockJobPond({ jobs: vpsJobs });
  try {
    const jobs = await fetchFreshJobs(fresh.url, {});
    assert.equal(jobs.length, 3);
    assert.ok(jobs.every((j) => j.source === 'unknown'));
  } finally {
    await fresh.close();
  }
});

test('fit_score from the server is a hint, never a substitute for local scoring', () => {
  const resume = {
    title: 'Software Engineer',
    skills: ['TypeScript', 'Node.js', 'PostgreSQL'],
  };
  const good = { ...JOBS[0], fit_score: 0.0 };
  const bad = { ...JOBS[1], fit_score: 1.0 };
  const ranked = rankJobs(resume, [bad, good]);
  assert.equal(
    ranked[0].id,
    'j1',
    'server fit_score=1.0 must not push an unrelated job above a locally-matching one',
  );
});

test('markPool sends {url, status} per the Dec 2026 contract', async () => {
  const bodies = [];
  const mock = await startMockJobPond({
    jobs: [],
    onRequest: (_q, _p, body) => bodies.push({ body, headers: null }),
  });
  try {
    await markPool(mock.url, { url: 'https://ats.example/j1', status: 'skipped' }, undefined, 'tok');
    assert.equal(bodies.length, 1);
    const sent = JSON.parse(bodies[0].body);
    assert.equal(sent.url, 'https://ats.example/j1');
    assert.equal(sent.status, 'skipped');
    assert.ok(!('jobId' in sent), 'old jobId field must be gone');
  } finally {
    await mock.close();
  }
});

test('markPool refuses to send the bearer token over plain http to a non-loopback host (issue #309)', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, status: 200 }; };
  await assert.rejects(
    () => markPool('http://167.233.41.251:3120', { url: 'https://ats.example/j1' }, fetchImpl, 'tok'),
    /refusing to send.*Bearer.*insecure|JOBLY_ALLOW_INSECURE_POOL/i,
  );
  assert.equal(called, false, 'request must not go out');
  // explicit dev opt-in permits it
  process.env.JOBLY_ALLOW_INSECURE_POOL = '1';
  try {
    await markPool('http://167.233.41.251:3120', { url: 'https://ats.example/j1' }, fetchImpl, 'tok');
    assert.ok(called, 'opt-in must allow the insecure call');
  } finally {
    delete process.env.JOBLY_ALLOW_INSECURE_POOL;
  }
  // tokenless http stays allowed (nothing to leak)
  await markPool('http://167.233.41.251:3120', { url: 'https://ats.example/j1' }, fetchImpl, undefined);
});

test('markPool allows http on loopback (mock) and https anywhere', async () => {
  let httpsCalled = false;
  const fetchImpl = async (u) => {
    if (u.startsWith('https://')) httpsCalled = true;
    return { ok: true, status: 200 };
  };
  // loopback mock keeps working over http
  const mock = await startMockJobPond({ jobs: [] });
  try {
    await markPool(mock.url, { url: 'https://ats.example/j1' }, undefined, 'tok');
  } finally {
    await mock.close();
  }
  // https + token works (issue #309 acceptance c; #558 host)
  await markPool('https://jobpond-jobly.pitchr.com.ng', { url: 'https://ats.example/j1' }, fetchImpl, 'tok');
  assert.ok(httpsCalled);
});

test('searchJobs rejects an invalid baseUrl', async () => {
  await assert.rejects(() => searchJobs('not-a-url', {}), /baseUrl must be/);
});

test('resumeKeywords extracts tokens from title, skills and summary', () => {
  const tokens = resumeKeywords({
    title: 'Software Engineer',
    skills: ['TypeScript', 'Node.js', 'React'],
    summary: 'Backend developer who loves PostgreSQL.',
  });
  for (const expected of ['software', 'engineer', 'typescript', 'postgresql']) {
    assert.ok(tokens.includes(expected), `expected token "${expected}" in ${JSON.stringify(tokens)}`);
  }
  assert.ok(!tokens.includes('the'));
});

test('scoreJob ranks a matching job far above an unrelated one', () => {
  const resume = {
    title: 'Software Engineer',
    skills: ['TypeScript', 'Node.js', 'PostgreSQL', 'React'],
    summary: 'Backend engineer focused on services and APIs.',
  };
  const good = scoreJob(resume, JOBS[0]);
  const bad = scoreJob(resume, JOBS[1]);

  assert.ok(good.score > 50, `expected good.score > 50, got ${good.score}`);
  assert.ok(bad.score < 20, `expected bad.score < 20, got ${bad.score}`);
  assert.ok(good.score > bad.score);
  assert.ok(good.matchedKeywords.includes('typescript'));
  assert.ok(good.reasons.length > 0);
  assert.ok(good.score >= 0 && good.score <= 100);
});

test('scoreJob gives a title-match bonus', () => {
  const resume = { title: 'Software Engineer', skills: [] };
  const noBonus = scoreJob(resume, { title: 'Barista', description: '' });
  const withBonus = scoreJob(resume, { title: 'Senior Software Engineer', description: '' });
  assert.ok(withBonus.score > noBonus.score);
  assert.ok(withBonus.reasons.includes('job title matches resume title'));
});

test('rankJobs sorts descending and attaches fit', () => {
  const resume = {
    title: 'Software Engineer',
    skills: ['TypeScript', 'Node.js', 'PostgreSQL'],
  };
  const ranked = rankJobs(resume, [JOBS[1], JOBS[0]]);
  assert.equal(ranked[0].id, 'j1');
  assert.equal(ranked[1].id, 'j2');
  assert.ok(ranked[0].fit.score >= ranked[1].fit.score);
  assert.ok(Array.isArray(ranked[0].fit.matchedKeywords));
});

test('rankJobs rejects a non-array', () => {
  assert.throws(() => rankJobs({}, null), /jobs must be an array/);
});

// --- IPC surface ---

function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
  };
}

test('registerJobPondHandlers exposes jobpond:search and scores against injected resume', async () => {
  const requests = [];
  const mock = await startMockJobPond({
    jobs: JOBS,
    onRequest: (q, path) => requests.push({ q, path }),
  });
  try {
    const ipc = fakeIpc();
    let resumeReads = 0;
    registerJobPondHandlers(ipc, {
      jobPondBaseUrl: mock.url,
      getParsedResume() {
        resumeReads += 1;
        return { title: 'Software Engineer', skills: ['TypeScript', 'Node.js'] };
      },
    });

    assert.ok(ipc.handlers.has('jobpond:search'), 'jobpond:search must be registered');

    const result = await ipc.handlers.get('jobpond:search')(
      {},
      { keywords: ['engineer'], location: 'Remote', limit: 10, resumeText: 'HACK' },
    );

    assert.ok(resumeReads === 1, 'resume profile should be read once from main-process deps');
    // Issue #243: the query's keywords must reach the service — keyword flows
    // go to GET /pool/search?q=… even when a resume is parsed (the resume
    // only re-ranks locally afterwards; /pool/fresh accepts no query).
    assert.equal(requests[0].path, '/pool/search');
    assert.equal(requests[0].q.get('limit'), '10');
    assert.equal(requests[0].q.get('q'), 'engineer');
    assert.ok(
      !requests[0].q.toString().includes('HACK'),
      'renderer-provided resume field must be dropped',
    );

    assert.equal(result.jobs.length, 2);
    assert.equal(result.jobs[0].id, 'https://ats.example/j1');
    assert.ok(result.jobs[0].fit.score > result.jobs[1].fit.score);
  } finally {
    await mock.close();
  }
});

test('jobpond:search returns unscored jobs when no resume is parsed yet', async () => {
  const mock = await startMockJobPond({ jobs: JOBS });
  try {
    const ipc = fakeIpc();
    registerJobPondHandlers(ipc, {
      jobPondBaseUrl: mock.url,
      getParsedResume: () => null,
    });
    const result = await ipc.handlers.get('jobpond:search')({}, { keywords: ['x'] });
    assert.equal(result.jobs.length, 2);
    assert.equal(result.jobs[0].fit, null);
  } finally {
    await mock.close();
  }
});

test('registerJobPondHandlers validates its arguments', () => {
  assert.throws(() => registerJobPondHandlers(null, {}), /ipcLike\.handle/);
  const ipc = fakeIpc();
  assert.throws(() => registerJobPondHandlers(ipc, {}), /jobPondBaseUrl/);
  assert.throws(
    () => registerJobPondHandlers(ipc, { jobPondBaseUrl: 'http://x' }),
    /getParsedResume/,
  );
});
