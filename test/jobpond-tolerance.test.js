import test from 'node:test';
import assert from 'node:assert/strict';

import { searchJobs, fetchFreshJobs } from '../src/jobpond/client.js';
import { startMockJobPond } from './mock-jobpond.js';

// PR-E (docs/control-plane-safety-design.md): JobPond boundary tolerance.
// One malformed row must never kill a whole page of results — bad rows are
// quarantined with a reason, the rest of the page returns normally.

const VALID = (url) => ({
  url,
  company: 'Acme',
  title: 'Engineer',
  location: 'Remote',
  source: 'greenhouse',
  description: 'Build things.',
});

test('a page with 1 malformed row + 9 valid rows returns 9 jobs + 1 quarantined entry (not an error)', async () => {
  const rows = Array.from({ length: 9 }, (_, i) => VALID(`https://ats.example/ok-${i}`));
  rows.push({ ...VALID('https://ats.example/bad'), title: 42 }); // malformed title
  const mock = await startMockJobPond({ jobs: rows });
  try {
    const result = await searchJobs(mock.url, {});
    assert.equal(result.length, 9, 'valid rows must survive one bad row');
    assert.equal(result.quarantined.length, 1);
    assert.match(result.quarantined[0].reason, /contract_violation/);
    assert.match(result.quarantined[0].reason, /title/);
    assert.ok(result.quarantined[0].raw != null, 'quarantine entry carries a raw value snippet');
  } finally {
    await mock.close();
  }
});

test('an all-malformed page returns 0 jobs + N quarantined (not an error)', async () => {
  const rows = [
    { url: 'https://ats.example/bad-title', company: 'A' },
    { title: 'No URL', company: 'B' },
    null,
  ];
  const mock = await startMockJobPond({ jobs: rows });
  try {
    const result = await searchJobs(mock.url, {});
    assert.equal(result.length, 0);
    assert.equal(result.quarantined.length, 3);
    for (const q of result.quarantined) {
      assert.match(q.reason, /contract_violation/);
    }
  } finally {
    await mock.close();
  }
});

test('missing / null / empty source still maps to "unknown" (row kept, not quarantined)', async () => {
  const rows = [
    { ...VALID('https://ats.example/a'), source: undefined },
    { ...VALID('https://ats.example/b'), source: null },
    { ...VALID('https://ats.example/c'), source: '' },
    { ...VALID('https://ats.example/d'), source: undefined }, // source missing entirely
  ];
  const mock = await startMockJobPond({ jobs: rows });
  try {
    const result = await fetchFreshJobs(mock.url, {});
    assert.equal(result.length, 4, 'source-tolerant rows must not be quarantined');
    assert.ok(result.quarantined.length === 0);
    for (const job of result) assert.equal(job.source, 'unknown');
  } finally {
    await mock.close();
  }
});

test('security-relevant fields stay strict: non-http(s) url REJECTS the page (security boundary wins)', async () => {
  const rows = [VALID('https://ats.example/ok'), VALID('javascript:alert(1)')];
  const mock = await startMockJobPond({ jobs: rows });
  try {
    // Issue #25 security-1: a dangerous URL scheme is a security boundary, not
    // a tolerance case — the whole page rejects instead of quarantining.
    await assert.rejects(() => searchJobs(mock.url, {}), /http\(s\)|url/i);
  } finally {
    await mock.close();
  }
});

test('contract_version is recorded when present, and not required', async () => {
  const withVersion = await startMockJobPond({
    jobs: [VALID('https://ats.example/a')],
    body: JSON.stringify({
      contract_version: '2026-12',
      jobs: [VALID('https://ats.example/a')],
    }),
  });
  try {
    const result = await searchJobs(withVersion.url, {});
    assert.equal(result.contract_version, '2026-12');
  } finally {
    await withVersion.close();
  }

  const withoutVersion = await startMockJobPond({ jobs: [VALID('https://ats.example/a')] });
  try {
    const result = await searchJobs(withoutVersion.url, {});
    assert.equal(result.contract_version, null, 'contract_version is optional');
  } finally {
    await withoutVersion.close();
  }
});
