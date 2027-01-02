import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  searchJobs,
  fetchFreshJobs
} from '../src/jobpond/client.js';
import { runJobPondSearch } from '../src/jobpond/search-route.js';
import { runFreshMatchSweep } from '../src/main/fresh-sweep-pipeline';
import { ApplyStore } from '../src/main/apply-queue';
import {
  matchDisplayedReference,
  matchQueueReference,
  selectDisplayedJobsForApply
} from '../src/main/apply-bridge';
import { validateApprovalJob } from '../src/main/approvals';
import { enqueueNewApprovals } from '../src/main/apply-queue';

/**
 * Issue #423 — JobPond applyable=1 + ce_fit_score integration.
 *
 * JobPond's pool agent added:
 *   - `&applyable=1` on /pool/fresh and /pool/search: returns only
 *     direct-ATS jobs (Greenhouse/Lever/Ashby/…), LinkedIn login-wall
 *     listings excluded SERVER-SIDE. This is what unblocks the real-fill
 *     QA round (the live pool used to be 100% LinkedIn-sourced).
 *   - `applyable` (0/1) and `ce_fit_score` (cross-encoder fit 0–1, null
 *     when unscored) on every row.
 *
 * Owner fallback spec: the LOCAL resume scorer stays primary. Wherever a
 * job's local fit is null (the no-resume case, or an unscored queue row),
 * the server ce_fit_score orders it instead of arrival order. When BOTH
 * exist, local wins (it is personalized to the user's resume) and the
 * server score only breaks ties. Null only when both are null → arrival.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-423-test-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Fake fetch that records every requested URL and answers with JSON. */
function jsonFetch(payload: unknown, captured: string[] = []): typeof fetch {
  return (async (url: unknown) => {
    captured.push(String(url));
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }) as unknown as typeof fetch;
}

const ROW = {
  title: 'Acme: Dev',
  company: '',
  location: 'Lagos',
  url: 'https://jobs.example/1',
  source: 'greenhouse',
  description: '',
  fit_score: null
};

describe('#423 client: applyable=1 query parameter', () => {
  it('GET /pool/fresh carries applyable=1 (existing params intact)', async () => {
    const captured: string[] = [];
    await fetchFreshJobs('http://pool.test', { limit: 5, days: 7 }, jsonFetch({ jobs: [] }, captured));
    const url = new URL(captured[0]);
    expect(url.pathname).toBe('/pool/fresh');
    expect(url.searchParams.get('applyable')).toBe('1');
    expect(url.searchParams.get('limit')).toBe('5');
    expect(url.searchParams.get('days')).toBe('7');
  });

  it('GET /pool/search carries applyable=1 (q/limit intact)', async () => {
    const captured: string[] = [];
    await searchJobs('http://pool.test', { keywords: ['frontend'], limit: 5 }, jsonFetch({ jobs: [] }, captured));
    const url = new URL(captured[0]);
    expect(url.pathname).toBe('/pool/search');
    expect(url.searchParams.get('applyable')).toBe('1');
    expect(url.searchParams.get('q')).toBe('frontend');
    expect(url.searchParams.get('limit')).toBe('5');
  });
});

describe('#423 client: applyable + ce_fit_score pass through normalizeJob', () => {
  it('carries applyable (0/1) and ce_fit_score alongside fit_score', async () => {
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/a', fit_score: 0.4, applyable: 1, ce_fit_score: 0.87 },
        { ...ROW, url: 'https://jobs.example/b', applyable: 0, ce_fit_score: 0.1 }
      ]
    };
    const jobs = await fetchFreshJobs('http://pool.test', {}, jsonFetch(payload));
    expect(jobs[0]).toMatchObject({ fit_score: 0.4, applyable: 1, ce_fit_score: 0.87 });
    expect(jobs[1]).toMatchObject({ applyable: 0, ce_fit_score: 0.1 });
  });

  it('null when the server omits the fields or sends garbage (forward-compatible)', async () => {
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/a' },
        { ...ROW, url: 'https://jobs.example/b', applyable: 'yes', ce_fit_score: 'high' }
      ]
    };
    const jobs = await fetchFreshJobs('http://pool.test', {}, jsonFetch(payload));
    expect(jobs[0].applyable).toBeNull();
    expect(jobs[0].ce_fit_score).toBeNull();
    expect(jobs[1].applyable).toBeNull();
    expect(jobs[1].ce_fit_score).toBeNull();
  });

  it('/pool/search rows carry the fields too', async () => {
    const payload = { jobs: [{ ...ROW, applyable: 1, ce_fit_score: 0.5 }] };
    const jobs = await searchJobs('http://pool.test', { keywords: ['dev'] }, jsonFetch(payload));
    expect(jobs[0]).toMatchObject({ applyable: 1, ce_fit_score: 0.5 });
  });
});

describe('#423 apply queue: ce_fit_score fallback ordering', () => {
  it('local fit null + ce present → ordered by ce desc (not arrival)', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'j1', title: 'A', company: 'C', url: 'https://x.example/1', source: 's', ceFitScore: 0.4 });
    store.enqueue({ id: 'j2', title: 'B', company: 'C', url: 'https://x.example/2', source: 's', ceFitScore: 0.9 });
    store.enqueue({ id: 'j3', title: 'D', company: 'C', url: 'https://x.example/3', source: 's', ceFitScore: 0.7 });
    expect(store.queued().map((r) => r.job_id)).toEqual(['j2', 'j3', 'j1']);
    store.close();
  });

  it('Issue #558 §2 blend supersedes the tiering: order = 0.6*local + 0.4*ce, server wins ties', async () => {
    const store = await tmpStore();
    // a: 0.6*0.4 + 0.4*0.1 = 0.28; b: 0.6*0.4 + 0.4*0.99 = 0.636 — same local,
    // the server score decides (b first)
    store.enqueue({ id: 'a', title: 'A', company: 'C', url: 'https://x.example/a', source: 's', fitScore: 40, ceFitScore: 0.1 });
    store.enqueue({ id: 'b', title: 'B', company: 'C', url: 'https://x.example/b', source: 's', fitScore: 40, ceFitScore: 0.99 });
    // c: ce-only 1.0 → its own weighted contribution 0.4*1.0 = 0.4 (above a,
    // below b — the old "ce-only is always below every local row" tier is gone)
    store.enqueue({ id: 'c', title: 'E', company: 'C', url: 'https://x.example/c', source: 's', ceFitScore: 1.0 });
    // d: local 10 → 0.6*0.1 = 0.06
    store.enqueue({ id: 'd', title: 'F', company: 'C', url: 'https://x.example/d', source: 's', fitScore: 10 });
    // e: no scores at all → arrival, last
    store.enqueue({ id: 'e', title: 'G', company: 'C', url: 'https://x.example/e', source: 's' });
    expect(store.queued().map((r) => r.job_id)).toEqual(['b', 'c', 'a', 'd', 'e']);
    store.close();
  });

  it('regression #155: fit-only ordering unchanged (scored desc, unscored arrival)', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'j1', title: 'A', company: 'C', url: 'https://x.example/1', source: 's', fitScore: 70 });
    store.enqueue({ id: 'j2', title: 'B', company: 'C', url: 'https://x.example/2', source: 's', fitScore: 90 });
    store.enqueue({ id: 'j3', title: 'D', company: 'C', url: 'https://x.example/3', source: 's' });
    expect(store.queued().map((r) => r.job_id)).toEqual(['j2', 'j1', 'j3']);
    store.close();
  });

  it('enqueue persists ceFitScore; re-enqueue refreshes it', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'j1', title: 'A', company: 'C', url: 'https://x.example/1', source: 's', ceFitScore: 0.87 });
    expect(store.list()[0].ceFitScore).toBe(0.87);
    store.enqueue({ id: 'j1', title: 'A', company: 'C', url: 'https://x.example/1', source: 's', ceFitScore: 0.2 });
    expect(store.list()[0].ceFitScore).toBe(0.2);
    store.close();
  });

  it('enqueueNewApprovals carries ce_fit_score from the approvals store', async () => {
    const store = await tmpStore();
    enqueueNewApprovals(store, [
      { job_id: 'n1', title: 'T', company: 'C', url: 'https://x.example/n1', source: 's', fit_score: null, ce_fit_score: 0.66 }
    ]);
    expect(store.list()[0].ceFitScore).toBe(0.66);
    store.close();
  });
});

describe('#423 apply bridge: ce fallback ranking', () => {
  const ceRows = (ce1: number, ce2: number) => [
    { id: 'd1', title: 'Dev at Alpha', company: 'Alpha', url: 'https://x.example/d1', source: 's', fitScore: null, ceFitScore: ce1 },
    { id: 'd2', title: 'Dev at Beta', company: 'Beta', url: 'https://x.example/d2', source: 's', fitScore: null, ceFitScore: ce2 }
  ];

  it('"that one" picks the top ce_fit_score row when no local fit exists', () => {
    const ref = matchDisplayedReference(ceRows(0.2, 0.8), 'apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matched[0].id).toBe('d2');
  });

  it('Issue #558 §2 blend: a strong server-only row outranks a weak local+ce row', () => {
    // d1: 0.6*0.05 + 0.4*0.1 = 0.07; d2: ce-only 0.9 → 0.4*0.9 = 0.36 → d2
    const rows = [
      { id: 'd1', title: 'Dev at Alpha', company: 'Alpha', url: 'https://x.example/d1', source: 's', fitScore: 5, ceFitScore: 0.1 },
      { id: 'd2', title: 'Dev at Beta', company: 'Beta', url: 'https://x.example/d2', source: 's', fitScore: null, ceFitScore: 0.9 }
    ];
    const ref = matchDisplayedReference(rows, 'apply to that one');
    expect(ref.matched[0].id).toBe('d2');
  });

  it('queue-side demonstrative ("that one") uses the ce fallback too', () => {
    const rows = [
      { job_id: 'q1', title: 'Dev at Alpha', company: 'Alpha', fitScore: null, ceFitScore: 0.3 },
      { job_id: 'q2', title: 'Dev at Beta', company: 'Beta', fitScore: null, ceFitScore: 0.7 }
    ];
    const ref = matchQueueReference(rows, 'apply to that one');
    expect(ref.matchedIds).toEqual(['q2']);
  });

  it('selectDisplayedJobsForApply top-N orders ce-only rows by ce desc', () => {
    const rows = [
      { id: 's1', title: 'Dev at Alpha', company: 'Alpha', url: 'https://x.example/s1', source: 's', fitScore: null, ceFitScore: 0.1 },
      { id: 's2', title: 'Dev at Beta', company: 'Beta', url: 'https://x.example/s2', source: 's', fitScore: null, ceFitScore: 0.9 },
      { id: 's3', title: 'Dev at Gamma', company: 'Gamma', url: 'https://x.example/s3', source: 's', fitScore: null, ceFitScore: 0.5 }
    ];
    const picked = selectDisplayedJobsForApply(rows, { message: 'the best ones', count: 2 });
    expect(picked.map((j) => j.id)).toEqual(['s2', 's3']);
  });

  it('regression #390: an exclusion clause is still never a named lookup (ce present)', () => {
    const ref = matchDisplayedReference(ceRows(0.2, 0.8), 'apply to the queued jobs except Alpha');
    expect(ref).toEqual({ matched: [], referenced: false, unmatched: false });
  });

  it('regression #390 queue-side: exclusion clause with ce present', () => {
    const rows = [
      { job_id: 'q1', title: 'Dev at Alpha', company: 'Alpha', fitScore: null, ceFitScore: 0.3 }
    ];
    const ref = matchQueueReference(rows, 'apply to the queued jobs except Alpha');
    expect(ref).toEqual({ matchedIds: [], referenced: false, unmatched: false });
  });
});

describe('#423 approvals gate: ce passthrough', () => {
  const APPROVAL = {
    id: 'a1',
    title: 'Dev',
    company: 'Acme',
    url: 'https://x.example/a1',
    source: 'greenhouse'
  };

  it('keeps ceFitScore from both payload shapes (ce_fit_score / ceFitScore)', () => {
    expect(validateApprovalJob({ ...APPROVAL, ce_fit_score: 0.55 }).ceFitScore).toBe(0.55);
    expect(validateApprovalJob({ ...APPROVAL, ceFitScore: 0.44 }).ceFitScore).toBe(0.44);
  });

  it('null when absent or non-numeric', () => {
    expect(validateApprovalJob({ ...APPROVAL }).ceFitScore).toBeNull();
    expect(validateApprovalJob({ ...APPROVAL, ce_fit_score: 'high' }).ceFitScore).toBeNull();
  });
});

describe('#423 search route: ce fallback when local fit is null (no resume)', () => {
  it('keyword search without a resume orders ce-only rows by ce desc; fit stays null', async () => {
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/1', title: 'Acme: Frontend Engineer', ce_fit_score: 0.2 },
        { ...ROW, url: 'https://jobs.example/2', title: 'Beta: Frontend Engineer', ce_fit_score: 0.8 },
        { ...ROW, url: 'https://jobs.example/3', title: 'Gamma: Frontend Engineer', ce_fit_score: 0.5 }
      ]
    };
    const r = await runJobPondSearch('http://pool.test', { keywords: ['frontend'] }, {
      getResume: () => null,
      fetchImpl: jsonFetch(payload)
    });
    expect(r.jobs.map((j) => j.ce_fit_score)).toEqual([0.8, 0.5, 0.2]);
    expect(r.jobs[0].fit).toBeNull();
  });

  it('with a resume: local fit primary, ce breaks ties between equal-local rows', async () => {
    // identical title+description → identical local score; only ce differs
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/1', title: 'Acme: Frontend Engineer', description: 'react typescript', ce_fit_score: 0.1 },
        { ...ROW, url: 'https://jobs.example/2', title: 'Beta: Frontend Engineer', description: 'react typescript', ce_fit_score: 0.9 }
      ]
    };
    const r = await runJobPondSearch('http://pool.test', { keywords: ['frontend'] }, {
      getResume: () => ({ title: 'Frontend Engineer', skills: ['react', 'typescript'], summary: '', text: 'react frontend typescript' }),
      fetchImpl: jsonFetch(payload)
    });
    expect(r.jobs.map((j) => j.ce_fit_score)).toEqual([0.9, 0.1]);
    expect(typeof r.jobs[0].fit.score).toBe('number');
  });

  it('regression #420: query relevance still outranks ce_fit_score', async () => {
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/1', title: 'Acme: Frontend Engineer', ce_fit_score: 0.1 },
        { ...ROW, url: 'https://jobs.example/2', title: 'Beta: AI Backend Researcher', ce_fit_score: 0.9 }
      ]
    };
    const r = await runJobPondSearch('http://pool.test', { keywords: ['frontend'] }, {
      getResume: () => ({ title: 'Frontend Engineer', skills: ['react'], summary: '', text: 'react frontend' }),
      fetchImpl: jsonFetch(payload)
    });
    expect(r.jobs[0].title).toContain('Frontend');
  });
});

describe('#423 fresh sweep: ce fallback when local fit is null (no resume)', () => {
  it('no resume → fresh jobs ordered by ce desc, fit null', async () => {
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/1', ce_fit_score: 0.2 },
        { ...ROW, url: 'https://jobs.example/2', ce_fit_score: 0.8 },
        { ...ROW, url: 'https://jobs.example/3', ce_fit_score: 0.5 }
      ]
    };
    const r = await runFreshMatchSweep({ baseUrl: 'http://pool.test', resume: null, seenIds: [], fetchImpl: jsonFetch(payload) });
    expect(r.noResume).toBe(true);
    expect(r.jobs.map((j) => j.ce_fit_score)).toEqual([0.8, 0.5, 0.2]);
    expect(r.jobs[0].fit).toBeNull();
  });

  it('with a resume: equal-local rows tie-broken by ce', async () => {
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/1', title: 'Acme: Frontend Engineer', description: 'react typescript', ce_fit_score: 0.1 },
        { ...ROW, url: 'https://jobs.example/2', title: 'Beta: Frontend Engineer', description: 'react typescript', ce_fit_score: 0.9 }
      ]
    };
    const r = await runFreshMatchSweep({
      baseUrl: 'http://pool.test',
      resume: { title: 'Frontend Engineer', skills: ['react', 'typescript'], summary: '', text: 'react frontend typescript' },
      seenIds: [],
      fetchImpl: jsonFetch(payload)
    });
    expect(r.jobs.map((j) => j.ce_fit_score)).toEqual([0.9, 0.1]);
  });
});
