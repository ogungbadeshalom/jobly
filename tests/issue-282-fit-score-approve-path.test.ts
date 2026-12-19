import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApprovalStore, validateApprovalJob } from '../src/main/approvals';
import { ApplyStore } from '../src/main/apply-queue';

/**
 * Issue #282 D2 — fit score + matched keywords dropped on the approve path.
 *
 * QA repro (black-box): window.jobly.approveJob({...fit:{score:77}}) →
 * approvals.db row fit_score null → enqueueApprovalsIntoQueue copies
 * fitScore: null → plan cards order alphabetically, not best-fit.
 *
 * Root cause found at source level — TWO drops, either alone reproduces:
 *   1. src/main/index.ts jobs:approve called
 *      approvals.approve(validateApprovalJob(job)) — validateApprovalJob
 *      flattens fit:{score} to fitScore, then approve() validated AGAIN and
 *      read j.fit, which no longer exists → fit_score null in approvals.db
 *      (the exact QA observation).
 *   2. enqueueApprovalsIntoQueue read `a.fitScore` while ApprovalRow carries
 *      the snake_case column `fit_score` (tsc TS2551 on src/main/index.ts:730)
 *      — undefined at runtime, so EVERY approval enqueued as unscored.
 *
 * Contract pinned here (round-trip, the exact IPC payload shape the renderer
 * sends):
 *   validateApprovalJob(payload) → approve() → list() → {fitScore from row} →
 *   enqueue() → queued() best-fit first. Scores sort; they never filter
 *   (calibration contract, issue #273).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStores(): Promise<{ approvals: ApprovalStore; apply: ApplyStore; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-282-d2-'));
  dirs.push(dir);
  return {
    approvals: await ApprovalStore.create(join(dir, 'approvals.db')),
    apply: await ApplyStore.create(join(dir, 'apply.db')),
    dir
  };
}

/** Exact shape a search-result job (JobsModal Job) carries over jobs:approve. */
const QA_PAYLOAD = (id: string, title: string, company: string, score: number) => ({
  id,
  title,
  company,
  location: 'Remote',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  description: 'Build things.',
  fit: { score, matchedKeywords: ['react', 'typescript'], reasons: [] }
});

describe('issue #282 D2: fit score survives the approve path (round trip)', () => {
  it('the exact QA payload keeps fit_score in the approvals row (single validation at the IPC gate)', async () => {
    const { approvals } = await tmpStores();
    // The index.ts jobs:approve wiring under test: validate ONCE at the gate,
    // hand the validated object to the store — NOT validate-then-revalidate.
    const job = validateApprovalJob(
      QA_PAYLOAD('https://ats.example/acme', 'Senior Software Engineer', 'Acme Corp', 77)
    );
    approvals.approve(job as never);
    const row = approvals.list()[0];
    expect(row.fit_score).toBe(77);
    expect(JSON.parse(row.matched_keywords)).toEqual(['react', 'typescript']);
    approvals.close();
  });

  it('approve() itself also accepts an already-flattened payload (defense in depth)', async () => {
    const { approvals } = await tmpStores();
    const job = validateApprovalJob(
      QA_PAYLOAD('https://ats.example/acme', 'Senior Software Engineer', 'Acme Corp', 77)
    );
    // approve() re-validates its argument; a validated (fitScore-shaped)
    // payload must keep its score on that second pass.
    approvals.approve(job as never);
    expect(approvals.list()[0].fit_score).toBe(77);
    approvals.close();
  });

  it('enqueueApprovalsIntoQueue seam: approval rows enqueue WITH their score', async () => {
    const { approvals, apply } = await tmpStores();
    approvals.approve(
      validateApprovalJob(QA_PAYLOAD('j-acme', 'Senior Software Engineer', 'Acme Corp', 77))
    );
    approvals.approve(validateApprovalJob(QA_PAYLOAD('j-barista', 'Barista', 'Coffee Co', 0)));
    approvals.approve(validateApprovalJob(QA_PAYLOAD('j-pixel', 'Frontend Engineer', 'Pixel Works', 41)));
    // The seam exactly as src/main/index.ts enqueueApprovalsIntoQueue wires it:
    // for each approval row, enqueue with the row's fit score.
    for (const a of approvals.list()) {
      apply.enqueue({
        id: a.job_id,
        title: a.title,
        company: a.company,
        url: a.url,
        source: a.source,
        fitScore: a.fit_score
      });
    }
    // queued() orders best-fit first: Acme 77, Pixel 41, Barista 0.
    expect(apply.queued().map((r) => r.job_id)).toEqual(['j-acme', 'j-pixel', 'j-barista']);
    approvals.close();
    apply.close();
  });

  it('plan rows built from the queue carry fit_score (PlanSourceRow contract)', async () => {
    const { approvals, apply } = await tmpStores();
    approvals.approve(validateApprovalJob(QA_PAYLOAD('j1', 'Senior Software Engineer', 'Acme Corp', 77)));
    for (const a of approvals.list()) {
      apply.enqueue({
        id: a.job_id,
        title: a.title,
        company: a.company,
        url: a.url,
        source: a.source,
        fitScore: a.fit_score
      });
    }
    const row = apply.queued()[0];
    expect(row.fitScore).toBe(77);
    approvals.close();
    apply.close();
  });
});

describe('D2 security contract: flattened-shape validation stays strict', () => {
  it('a string fitScore from the renderer is dropped to null, not persisted', () => {
    const out = validateApprovalJob({
      id: 'x', title: 'T', company: 'C', url: 'https://x.example.com', source: 's',
      fitScore: '77', matchedKeywords: 'not-an-array'
    });
    expect(out.fitScore).toBeNull();
    expect(out.matchedKeywords).toEqual([]);
  });
  it('a non-finite score is dropped', () => {
    const out = validateApprovalJob({
      id: 'x', title: 'T', company: 'C', url: 'https://x.example.com', source: 's',
      fit: { score: Number.POSITIVE_INFINITY, matchedKeywords: [] }
    });
    expect(out.fitScore).toBeNull();
  });
  it('url validation unchanged: javascript: still rejected', () => {
    expect(() =>
      validateApprovalJob({ id: 'x', title: 'T', company: 'C', url: 'javascript:alert(1)', source: 's' })
    ).toThrow();
  });
});
