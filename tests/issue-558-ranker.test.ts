import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchFreshJobs } from '../src/jobpond/client.js';
import { rankJobs } from '../src/jobpond/fit-score.js';
import { runJobPondSearch } from '../src/jobpond/search-route.js';
import { runFreshMatchSweep } from '../src/main/fresh-sweep-pipeline';
import { ApplyStore } from '../src/main/apply-queue';
import { matchDisplayedReference } from '../src/main/apply-bridge';
import { ApplyAgent } from '../src/main/apply-agent';
import { classifyTaxonomy } from '../src/main/failure-taxonomy';
import { buildApplyAnalytics } from '../src/main/apply-analytics';
import { clearSearchError } from '../src/main/search-error-state';
import type { JournalEntry } from '../src/main/apply-journal';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #558 §2 — USE THE PEOPLE RANKER SCORES (People2JobRanker).
 *
 * Owner spec (verbatim, all mandatory):
 *  - every row carries a cross-encoder fit score (ce_fit_score / fit_score,
 *    0-1). USE IT as a primary ranking signal, not decoration: BLEND with the
 *    local resume scorer — final = 0.6*local + 0.4*fit_score when both exist;
 *    server score wins ties.
 *  - APPLY GATE: do not apply to jobs below a fit threshold (start at
 *    fit < 0.35 → auto-skip, log the skip; threshold is CONFIG, not a
 *    constant).
 *  - rows with no score → local-scoring fallback AND the fact SURFACED in the
 *    UI — never silently present unranked results as ranked.
 *  - rows' company field may be an HTML blob; derive clean company from the
 *    "Company: Role" title prefix when needed.
 *
 * This supersedes the #423 owner fallback spec ("local always wins, ce only
 * breaks ties") — the blend IS the new ordering contract.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-558-ranker-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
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

// ── 1. THE BLEND: queue ordering (the apply order, queued()) ─────────────

describe('#558 blend: ApplyStore.queued() ordering', () => {
  it('blends local (0-100) and server (0-1): 0.6*local + 0.4*fit_score', async () => {
    const store = await tmpStore();
    // a: 0.6*0.8 + 0.4*0.1 = 0.52 — high local, weak server
    store.enqueue({ id: 'a', title: 'A', company: 'C', url: 'https://x.example/a', source: 's', fitScore: 80, ceFitScore: 0.1 });
    // b: 0.6*0.5 + 0.4*0.9 = 0.66 — weaker local, strong server → FIRST
    store.enqueue({ id: 'b', title: 'B', company: 'C', url: 'https://x.example/b', source: 's', fitScore: 50, ceFitScore: 0.9 });
    expect(store.queued().map((r) => r.job_id)).toEqual(['b', 'a']);
    store.close();
  });

  it('server score wins ties: equal local fit → the higher server score first', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'weak', title: 'A', company: 'C', url: 'https://x.example/w', source: 's', fitScore: 70, ceFitScore: 0.1 });
    store.enqueue({ id: 'strong', title: 'B', company: 'C', url: 'https://x.example/s', source: 's', fitScore: 70, ceFitScore: 0.9 });
    expect(store.queued().map((r) => r.job_id)).toEqual(['strong', 'weak']);
    store.close();
  });

  it('a strong server-only row outranks a weak locally-scored row (supersedes #423 tiering)', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'weak-local', title: 'A', company: 'C', url: 'https://x.example/wl', source: 's', fitScore: 10 });
    store.enqueue({ id: 'strong-server', title: 'B', company: 'C', url: 'https://x.example/ss', source: 's', ceFitScore: 0.9 });
    expect(store.queued().map((r) => r.job_id)).toEqual(['strong-server', 'weak-local']);
    store.close();
  });

  it('a locally-scored row with both scores still beats a max server-only row', async () => {
    const store = await tmpStore();
    // 0.6*0.8 + 0.4*0.1 = 0.52 vs server-only 1.0 → 0.4
    store.enqueue({ id: 'blended', title: 'A', company: 'C', url: 'https://x.example/bl', source: 's', fitScore: 80, ceFitScore: 0.1 });
    store.enqueue({ id: 'server-max', title: 'B', company: 'C', url: 'https://x.example/sm', source: 's', ceFitScore: 1.0 });
    expect(store.queued().map((r) => r.job_id)).toEqual(['blended', 'server-max']);
    store.close();
  });

  it('unscored rows keep arrival order after every scored row', async () => {
    const store = await tmpStore();
    store.enqueue({ id: 'n1', title: 'A', company: 'C', url: 'https://x.example/n1', source: 's' });
    store.enqueue({ id: 'scored', title: 'B', company: 'C', url: 'https://x.example/sc', source: 's', fitScore: 70 });
    store.enqueue({ id: 'n2', title: 'C', company: 'C', url: 'https://x.example/n2', source: 's' });
    const order = store.queued().map((r) => r.job_id);
    expect(order[0]).toBe('scored');
    expect(order.slice(1)).toEqual(['n1', 'n2']);
    store.close();
  });
});

// ── 2. THE BLEND: displayed ranking (rankJobs + the bridge) ──────────────

describe('#558 blend: rankJobs displayed ordering', () => {
  const resume = {
    title: 'Frontend Engineer',
    skills: ['react', 'typescript'],
    summary: '',
    text: 'react frontend typescript'
  };

  it('identical local fit → the server cross-encoder score orders the rows', () => {
    const jobs = [
      { id: 'weak', title: 'Acme: Frontend Engineer', description: 'react typescript', fit_score: 0.1, ce_fit_score: null },
      { id: 'strong', title: 'Beta: Frontend Engineer', description: 'react typescript', fit_score: 0.9, ce_fit_score: null }
    ];
    const ranked = rankJobs(resume, jobs as never);
    expect(ranked.map((j) => j.id)).toEqual(['strong', 'weak']);
  });

  it('rankJobs does not depend on a pre-sorted array (the blend lives in the comparator)', () => {
    // Same rows, arrival order flipped: the result must be identical.
    const jobs = [
      { id: 'strong', title: 'Beta: Frontend Engineer', description: 'react typescript', fit_score: 0.9, ce_fit_score: null },
      { id: 'weak', title: 'Acme: Frontend Engineer', description: 'react typescript', fit_score: 0.1, ce_fit_score: null }
    ];
    const ranked = rankJobs(resume, jobs as never);
    expect(ranked.map((j) => j.id)).toEqual(['strong', 'weak']);
  });
});

describe('#558 blend: apply-bridge displayed selection', () => {
  it('"that one" picks the blend-top row (server score lifts the weaker-local row)', () => {
    const rows = [
      { id: 'd1', title: 'Dev at Alpha', company: 'Alpha', url: 'https://x.example/d1', source: 's', fitScore: 80, ceFitScore: 0.1 },
      { id: 'd2', title: 'Dev at Beta', company: 'Beta', url: 'https://x.example/d2', source: 's', fitScore: 50, ceFitScore: 0.9 }
    ];
    const ref = matchDisplayedReference(rows, 'apply to that one');
    expect(ref.matched[0].id).toBe('d2');
  });

  it('equal local fit → the server score decides the demonstrative pick', () => {
    const rows = [
      { id: 'd1', title: 'Dev at Alpha', company: 'Alpha', url: 'https://x.example/d1', source: 's', fitScore: 70, ceFitScore: 0.2 },
      { id: 'd2', title: 'Dev at Beta', company: 'Beta', url: 'https://x.example/d2', source: 's', fitScore: 70, ceFitScore: 0.8 }
    ];
    const ref = matchDisplayedReference(rows, 'apply to that one');
    expect(ref.matched[0].id).toBe('d2');
  });
});

// ── 3. THE APPLY GATE: fit < threshold → auto-skip, logged, CONFIG ───────

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

interface FakePageState {
  url: string;
}

function fakePage(opts: { url?: string } = {}) {
  const state: FakePageState = { url: opts.url ?? JOB.url };
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      state.url = url;
    }) as unknown as Page['goto'],
    url: () => state.url,
    isClosed: () => false,
    evaluate: (async () => ({
      ok: true,
      fields: [
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
      ],
      submitText: 'Submit'
    })) as unknown as Page['evaluate'],
    screenshot: async () => Buffer.from('png')
  };
  page.locator = ((_selector: string) => {
    const stub = {
      count: async () => 1,
      first: () => stub,
      fill: async () => {},
      click: async () => {},
      evaluate: async () => 'input',
      getAttribute: async () => 'text',
      selectOption: async () => {}
    };
    return stub as never;
  }) as unknown as Page['locator'];
  return { page: page as Page, state };
}

function fakeContext(page: Page): BrowserContext {
  return {
    newPage: async () => page,
    close: async () => {}
  } as unknown as BrowserContext;
}

function makeAgent(
  store: ApplyStore,
  ctx: BrowserContext,
  opts: { launchContext?: (dir: string) => Promise<BrowserContext>; onStateChange?: (id: string, state: string) => void } = {}
) {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer',
      skills: ['js'],
      summary: '',
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.c'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: opts.onStateChange ?? (() => {}),
    launchContext: opts.launchContext ?? (async () => ctx)
  });
}

describe('#558 apply gate: server fit below threshold → auto-skip', () => {
  it('skips a queued row with server fit 0.2 (< 0.35): state skipped, reason logged, NO browser launch', async () => {
    const store = await tmpStore();
    store.enqueue({ ...JOB, ceFitScore: 0.2 });
    const states: string[] = [];
    const launch = vi.fn(async () => fakeContext(fakePage().page));
    const agent = makeAgent(store, fakeContext(fakePage().page), {
      launchContext: launch as unknown as (dir: string) => Promise<BrowserContext>,
      onStateChange: (_id, state) => states.push(state)
    });
    await agent.processJob(JOB.id);
    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('skipped');
    expect(row.error).toContain('fit_below_threshold');
    expect(launch).not.toHaveBeenCalled();
    expect(states).toContain('skipped');
    store.close();
  });

  it('a row AT the threshold (0.35) is not skipped — the gate is fit < 0.35', async () => {
    const store = await tmpStore();
    store.enqueue({ ...JOB, ceFitScore: 0.35 });
    const launch = vi.fn(async () => fakeContext(fakePage().page));
    const agent = makeAgent(store, fakeContext(fakePage().page), {
      launchContext: launch as unknown as (dir: string) => Promise<BrowserContext>
    });
    await agent.processJob(JOB.id).catch(() => {});
    expect(store.getByJobId(JOB.id)!.state).not.toBe('skipped');
    expect(launch).toHaveBeenCalled();
    store.close();
  });

  it('a row with NO server score is never gated (the local-fallback rows)', async () => {
    const store = await tmpStore();
    store.enqueue({ ...JOB });
    const launch = vi.fn(async () => fakeContext(fakePage().page));
    const agent = makeAgent(store, fakeContext(fakePage().page), {
      launchContext: launch as unknown as (dir: string) => Promise<BrowserContext>
    });
    await agent.processJob(JOB.id).catch(() => {});
    expect(store.getByJobId(JOB.id)!.state).not.toBe('skipped');
    expect(launch).toHaveBeenCalled();
    store.close();
  });

  it('the threshold is CONFIG: a lower env threshold lets a 0.2-fit row through', async () => {
    const store = await tmpStore();
    store.enqueue({ ...JOB, ceFitScore: 0.2 });
    const prev = process.env.JOBLY_FIT_GATE_THRESHOLD;
    process.env.JOBLY_FIT_GATE_THRESHOLD = '0.1';
    try {
      const launch = vi.fn(async () => fakeContext(fakePage().page));
      const agent = makeAgent(store, fakeContext(fakePage().page), {
        launchContext: launch as unknown as (dir: string) => Promise<BrowserContext>
      });
      await agent.processJob(JOB.id).catch(() => {});
      expect(store.getByJobId(JOB.id)!.state).not.toBe('skipped');
      expect(launch).toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.JOBLY_FIT_GATE_THRESHOLD;
      else process.env.JOBLY_FIT_GATE_THRESHOLD = prev;
    }
    store.close();
  });
});

// ── 4. CONFIG: the threshold resolver ─────────────────────────────────────

describe('#558 config: fit-gate threshold', () => {
  it('JOBLY_FIT_GATE_THRESHOLD overrides the default; garbage falls back; bounds clamp', async () => {
    const { resolveFitGateThreshold, FIT_GATE_THRESHOLD_DEFAULT } = await import('../src/main/config');
    expect(FIT_GATE_THRESHOLD_DEFAULT).toBe(0.35);
    expect(resolveFitGateThreshold({})).toBe(0.35);
    expect(resolveFitGateThreshold({ JOBLY_FIT_GATE_THRESHOLD: '0.5' })).toBe(0.5);
    expect(resolveFitGateThreshold({ JOBLY_FIT_GATE_THRESHOLD: 'banana' })).toBe(0.35);
    expect(resolveFitGateThreshold({ JOBLY_FIT_GATE_THRESHOLD: '2' })).toBe(0.35);
    expect(resolveFitGateThreshold({ JOBLY_FIT_GATE_THRESHOLD: '-1' })).toBe(0.35);
  });
});

// ── 5. ANALYTICS: fit_below_threshold lands in the skip-reason breakdown ──

describe('#558 analytics: fit_below_threshold in the taxonomy + breakdown', () => {
  it('classifyTaxonomy names the fit-gate skip', () => {
    expect(classifyTaxonomy('fit_below_threshold — server fit 0.21 < 0.35')).toBe('FIT_BELOW_THRESHOLD');
  });

  it('skipped rows count in a per-platform skipped bucket + the reason breakdown, NOT as attempts', () => {
    const entries: JournalEntry[] = [
      {
        jobId: 's1',
        title: 'A',
        company: 'C',
        step: 'SKIPPED',
        result: 'skipped',
        taxonomy: 'FIT_BELOW_THRESHOLD',
        detail: 'fit_below_threshold — server fit 0.21 < 0.35',
        url: 'https://x.example/s1',
        ats: 'greenhouse'
      },
      {
        jobId: 's2',
        title: 'B',
        company: 'C',
        step: 'SKIPPED',
        result: 'skipped',
        taxonomy: 'CAPTCHA_FAILED',
        detail: 'captcha — unsolvable',
        url: 'https://x.example/s2',
        ats: 'greenhouse'
      },
      {
        jobId: 'ok1',
        title: 'D',
        company: 'C',
        step: 'SUBMITTED',
        result: 'submitted',
        taxonomy: null,
        url: 'https://x.example/ok1',
        ats: 'greenhouse'
      }
    ] as unknown as JournalEntry[];
    const a = buildApplyAnalytics(entries, []);
    expect(a.failureReasons).toContainEqual({ reason: 'FIT_BELOW_THRESHOLD', count: 1 });
    expect(a.failureReasons).toContainEqual({ reason: 'CAPTCHA_FAILED', count: 1 });
    const gh = a.byPlatform.greenhouse;
    expect(gh?.skipped).toBe(2);
    expect(gh?.attempts).toBe(1);
    expect(gh?.submitted).toBe(1);
    expect(a.totalAttempts).toBe(1);
  });
});

// ── 6. NO-SCORE ROWS: the local fallback is SURFACED, never silent ────────

describe('#558 surfacing: serverScored rides the search + sweep results', () => {
  it('search-route marks a feed with NO server scores as serverScored:false', async () => {
    const payload = { jobs: [{ ...ROW, url: 'https://jobs.example/1' }, { ...ROW, url: 'https://jobs.example/2' }] };
    const r = await runJobPondSearch('http://pool.test', {}, {
      getResume: () => ({ title: 'Frontend Engineer', skills: ['react'], summary: '', text: 'react frontend' }),
      fetchImpl: jsonFetch(payload)
    });
    expect(r.serverScored).toBe(false);
  });

  it('search-route marks a scored feed as serverScored:true', async () => {
    const payload = { jobs: [{ ...ROW, url: 'https://jobs.example/1', ce_fit_score: 0.4 }] };
    const r = await runJobPondSearch('http://pool.test', {}, {
      getResume: () => null,
      fetchImpl: jsonFetch(payload)
    });
    expect(r.serverScored).toBe(true);
  });

  it('the no-resume fallback orders by the server score even when only fit_score is present', async () => {
    const payload = {
      jobs: [
        { ...ROW, url: 'https://jobs.example/1', fit_score: 0.2 },
        { ...ROW, url: 'https://jobs.example/2', fit_score: 0.8 },
        { ...ROW, url: 'https://jobs.example/3', fit_score: 0.5 }
      ]
    };
    const r = await runJobPondSearch('http://pool.test', {}, {
      getResume: () => null,
      fetchImpl: jsonFetch(payload)
    });
    expect(r.jobs.map((j) => (j as { fit_score: number }).fit_score)).toEqual([0.8, 0.5, 0.2]);
  });

  it('the fresh sweep carries serverScored too', async () => {
    const unscored = await runFreshMatchSweep({
      baseUrl: 'http://pool.test',
      resume: null,
      seenIds: [],
      fetchImpl: jsonFetch({ jobs: [{ ...ROW, url: 'https://jobs.example/1' }] })
    });
    expect(unscored.serverScored).toBe(false);
    const scored = await runFreshMatchSweep({
      baseUrl: 'http://pool.test',
      resume: null,
      seenIds: [],
      fetchImpl: jsonFetch({ jobs: [{ ...ROW, url: 'https://jobs.example/1', ce_fit_score: 0.6 }] })
    });
    expect(scored.serverScored).toBe(true);
  });

  it('clearSearchError keeps serverScored on the reopen snapshot', () => {
    const flagged = clearSearchError([], { serverScored: false });
    expect(flagged.serverScored).toBe(false);
    const scored = clearSearchError([], { serverScored: true, stale: true, cachedAgeS: 10 });
    expect(scored.serverScored).toBe(true);
    expect(scored.stale).toBe(true);
    const absent = clearSearchError([]);
    expect('serverScored' in absent).toBe(false);
  });
});

// ── 7. COMPANY: the "Company: Role" title prefix vs the HTML blob ─────────

describe('#558 company: HTML blob → clean company from the title prefix', () => {
  it('pins: a plain company name passes through untouched (AT&T has no tags)', async () => {
    const jobs = await fetchFreshJobs('http://pool.test', {}, jsonFetch({
      jobs: [{ ...ROW, url: 'https://jobs.example/1', company: 'AT&T', title: 'Dev' }]
    }));
    expect(jobs[0].company).toBe('AT&T');
  });

  it('pins: an HTML-blob company with a "Company: Role" title → the title prefix', async () => {
    const jobs = await fetchFreshJobs('http://pool.test', {}, jsonFetch({
      jobs: [{ ...ROW, url: 'https://jobs.example/1', company: '<p><strong>Acme Corp</strong></p>', title: 'Acme Corp: Dev' }]
    }));
    expect(jobs[0].company).toBe('Acme Corp');
  });

  it('an ENTITY-encoded blob is a blob too → the title prefix wins', async () => {
    const jobs = await fetchFreshJobs('http://pool.test', {}, jsonFetch({
      jobs: [{ ...ROW, url: 'https://jobs.example/1', company: '&lt;p&gt;Acme Corp&lt;/p&gt;', title: 'Acme Corp: Dev' }]
    }));
    expect(jobs[0].company).toBe('Acme Corp');
  });

  it('blob company + no "Company: " prefix in the title → the stripped tag text', async () => {
    const jobs = await fetchFreshJobs('http://pool.test', {}, jsonFetch({
      jobs: [{ ...ROW, url: 'https://jobs.example/1', company: '<p><strong>Acme Corp</strong></p>', title: 'Senior Dev' }]
    }));
    expect(jobs[0].company).toBe('Acme Corp');
  });

  it('entity blob + no prefix → the decoded text', async () => {
    const jobs = await fetchFreshJobs('http://pool.test', {}, jsonFetch({
      jobs: [{ ...ROW, url: 'https://jobs.example/1', company: '&lt;p&gt;Beta LLC&lt;/p&gt;', title: 'Senior Dev' }]
    }));
    expect(jobs[0].company).toBe('Beta LLC');
  });
});
