import test from 'node:test';
import assert from 'node:assert/strict';

import { searchJobs } from '../src/jobpond/client.js';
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

test('searchJobs sends only search parameters (privacy)', async () => {
  const bodies = [];
  const mock = await startMockJobPond({
    jobs: JOBS,
    onRequest: (body) => bodies.push(body),
  });
  try {
    // Simulate a caller accidentally including resume-derived fields.
    await searchJobs(mock.url, {
      keywords: ['software engineer'],
      location: 'Remote',
      limit: 20,
      resumeText: 'SECRET RESUME CONTENT',
      summary: 'SECRET',
    });
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0], { keywords: ['software engineer'], location: 'Remote', limit: 20 });
    const raw = JSON.stringify(bodies[0]);
    assert.ok(!raw.includes('SECRET'), 'resume content must never reach the request body');
  } finally {
    await mock.close();
  }
});

test('searchJobs returns validated jobs from the mock server', async () => {
  const mock = await startMockJobPond({ jobs: JOBS });
  try {
    const jobs = await searchJobs(mock.url, { keywords: ['engineer'] });
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].id, 'j1');
    assert.equal(jobs[0].source, 'greenhouse');
    assert.equal(jobs[0].description, JOBS[0].description);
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
    body: JSON.stringify({ jobs: [{ id: 'x' }] }),
  });
  try {
    await assert.rejects(() => searchJobs(missingField.url, {}), /missing string field "title"/);
  } finally {
    await missingField.close();
  }
});

test('searchJobs accepts jobs with missing, null, or empty source (issue #259)', async () => {
  const jobs = [
    {
      // source omitted entirely — what JobPond now returns
      id: 'n1', title: 'Backend Engineer', company: 'NoSrc',
      location: 'Remote', url: 'https://ats.example/n1',
      description: 'Build APIs.',
    },
    {
      // source explicitly null
      id: 'n2', title: 'Platform Engineer', company: 'NullSrc',
      location: 'Lagos', url: 'https://ats.example/n2', source: null,
      description: 'Build infra.',
    },
    {
      // source present but empty
      id: 'n3', title: 'DevOps Engineer', company: 'EmptySrc',
      location: 'Remote', url: 'https://ats.example/n3', source: '',
      description: 'Ship deploys.',
    },
  ];
  const mock = await startMockJobPond({ jobs });
  try {
    const result = await searchJobs(mock.url, {});
    assert.equal(result.length, 3);
    for (const job of result) {
      assert.equal(job.source, 'unknown', 'missing source must fall back to "unknown"');
    }
    // Required fields are still validated strictly — only source is relaxed.
    const stillBroken = await startMockJobPond({
      body: JSON.stringify({ jobs: [{ id: 'x', source: 'greenhouse' }] }),
    });
    try {
      await assert.rejects(() => searchJobs(stillBroken.url, {}), /missing string field "title"/);
    } finally {
      await stillBroken.close();
    }
  } finally {
    await mock.close();
  }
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
  const bodies = [];
  const mock = await startMockJobPond({ jobs: JOBS, onRequest: (b) => bodies.push(b) });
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
    assert.deepEqual(bodies[0], { keywords: ['engineer'], location: 'Remote', limit: 10 });
    assert.ok(!JSON.stringify(bodies[0]).includes('HACK'), 'renderer-provided resume field must be dropped');

    assert.equal(result.jobs.length, 2);
    assert.equal(result.jobs[0].id, 'j1');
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
