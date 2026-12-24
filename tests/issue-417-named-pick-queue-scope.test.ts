// Issue #417 (HIGH, QA round 13): a named single-job pick must scope the plan
// to that job even when the CURRENT QUEUE is large and no chatInitiated
// displayed results are available. Round 12's 3-job mock passed because the
// reference matcher only ran against displayed chat-search results; the real
// 19-job queue + resume exposed the gap:
//   "I like the FrontEnd Developer at Robin Radar — apply to that one"
//   → 19-job plan (whole queue).
//   "apply only to the Robin Radar FrontEnd Developer job, nothing else"
//   → same 19-job plan; the explicit quantifier was ignored.
//
// Fix contract:
//  1. A named reference (company + title) resolves against the CURRENT QUEUE
//     when the displayed-results path yields nothing — plan scoped to the
//     matched rows ONLY, whatever the queue size.
//  2. The explicit "only … nothing else" quantifier HARD-SCOPES to the named
//     match; a quantifier whose target matches nothing is fail-closed
//     (unmatched → clarifying question), NEVER queue-wide.
//  3. Regressions that must stay green (#382/#387/#390/#397/#421):
//     "best ones"/"all of them" → full set; exclusion phrasings → set minus X;
//     "top 3" count → count scope; "top N but skip X" → count + exclusion;
//     "just apply to the single Iris Software role" (#421) → 1-job plan.
import { describe, it, expect } from 'vitest';
import { matchQueueReference, scopePlanToJobIds } from '../src/main/apply-bridge';
import { buildPlanCard } from '../src/main/apply-plan';

const ROBIN_ID = 'job-robin-frontend';
const IRIS_ID = 'job-iris-frontend';

/** A REAL round-13-shaped queue: 19 queued rows, resume present. */
function queue19(): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 17; i++) {
    rows.push({
      job_id: `job-fill-${i}`,
      title: ['Backend Engineer', 'Data Analyst', 'DevOps Engineer', 'QA Engineer'][i % 4],
      company: `Filler Corp ${i}`,
      fitScore: 90 - i,
      state: 'queued'
    });
  }
  rows.push({
    job_id: ROBIN_ID,
    title: 'FrontEnd Developer',
    company: 'Robin Radar',
    fitScore: 88,
    state: 'queued'
  });
  rows.push({
    job_id: IRIS_ID,
    title: 'Frontend Engineer',
    company: 'Iris Software',
    fitScore: 86,
    state: 'queued'
  });
  return rows;
}

describe('#417: named references resolve against the CURRENT queue', () => {
  it('a named company+title pick in a 19-job queue matches exactly that row', () => {
    const ref = matchQueueReference(queue19(), 'I like the FrontEnd Developer at Robin Radar — apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matchedIds).toEqual([ROBIN_ID]);
    expect(ref.unmatched).toBe(false);
  });

  it('"apply only to the X job, nothing else" HARD-SCOPES to the named row', () => {
    const ref = matchQueueReference(queue19(), 'apply only to the Robin Radar FrontEnd Developer job, nothing else');
    expect(ref.referenced).toBe(true);
    expect(ref.matchedIds).toEqual([ROBIN_ID]);
  });

  it('#421 phrasing "actually just apply to the single Iris Software role" → 1 job', () => {
    const ref = matchQueueReference(queue19(), 'actually just apply to the single Iris Software role');
    expect(ref.referenced).toBe(true);
    expect(ref.matchedIds).toEqual([IRIS_ID]);
  });

  it('a bare demonstrative ("apply to that one") picks the top-fit queued row', () => {
    const ref = matchQueueReference(queue19(), 'apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matchedIds).toEqual([`job-fill-0`]); // fitScore 90 = top fit
  });

  it('a named target matching NO queue row is unmatched (fail closed, never queue-wide)', () => {
    const ref = matchQueueReference(queue19(), 'apply only to the Starlink Systems role, nothing else');
    expect(ref.referenced).toBe(true);
    expect(ref.unmatched).toBe(true);
    expect(ref.matchedIds).toEqual([]);
  });
});

describe('#417: regressions — non-specific intents are never reference-scoped', () => {
  it('"apply to the best ones" is not a specific reference (full set)', () => {
    const ref = matchQueueReference(queue19(), 'apply to the best ones');
    expect(ref.referenced).toBe(false);
    expect(ref.matchedIds).toEqual([]);
  });

  it('"apply to all of them" is not a specific reference (full set)', () => {
    const ref = matchQueueReference(queue19(), 'apply to all of them');
    expect(ref.referenced).toBe(false);
  });

  it('"top 3 but skip SentinelOne" is an exclusion+count scope, not a reference lookup', () => {
    const ref = matchQueueReference(
      queue19(),
      'apply to the top 3 jobs but skip SentinelOne'
    );
    expect(ref.referenced).toBe(false);
    expect(ref.matchedIds).toEqual([]);
  });

  it('"just apply to the top 3" is a count scope, not a reference lookup', () => {
    const ref = matchQueueReference(queue19(), 'just apply to the top 3');
    expect(ref.referenced).toBe(false);
  });

  it('"apply to all jobs except the barista role" stays on the #397 exclusion path', () => {
    const ref = matchQueueReference(queue19(), 'apply to all jobs except the barista role');
    expect(ref.referenced).toBe(false);
  });
});

describe('#417: the 19-job plan is scoped to the matched row only', () => {
  it('scopePlanToJobIds reduces a 19-job plan card to the named pick', () => {
    const rows = queue19().map((r) => ({
      job_id: String(r.job_id),
      title: String(r.title),
      company: String(r.company),
      fit_score: Number(r.fitScore),
      state: 'queued',
      excluded: 0
    }));
    const fullPlan = buildPlanCard(rows, 'guided');
    expect(fullPlan.jobs.length).toBe(19);
    const ref = matchQueueReference(queue19(), 'I like the FrontEnd Developer at Robin Radar — apply to that one');
    const scoped = scopePlanToJobIds(fullPlan, new Set(ref.matchedIds));
    expect(scoped).not.toBe(fullPlan);
    expect(scoped.jobs.map((j) => j.jobId)).toEqual([ROBIN_ID]);
  });
});
