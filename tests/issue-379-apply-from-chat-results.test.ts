// Issue #379 (HIGH): "apply to the best ones" after a chat search yielded an
// EMPTY plan — chat-initiated searches are display-only (#375, by design) but
// applyIntent built the plan only from applyStore.queued(), and there was no
// bridge from the DISPLAYED chat-search results into the queue/approvals.
// Fresh profiles could therefore never apply anything through chat, and the
// empty plan was narrated as "Here's the plan — 0 jobs queued…" (a dead end).
//
// Fix contract:
//  1. Apply intent over DISPLAYED chat-search results bridges exactly the
//     referenced displayed results into the queue (user-initiated — NOT the
//     auto-enqueue #375 forbids) and builds a non-empty plan.
//  2. "…apply to that one" referencing a displayed job plans that job.
//  3. Fresh profile (empty queue): chat search → apply intent → plan.
//  4. Empty plan without explanation is never narrated again — the chat says
//     exactly why nothing could be planned.
//  5. Regression: #375's no-auto-enqueue guarantee holds — the bridge runs
//     ONLY on apply intent, never on the search turn itself.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectDisplayedJobsForApply } from '../src/main/apply-bridge';
import { buildPlanCard } from '../src/main/apply-plan';
import { applyStartNarration, handleChatSend, type ApplyStartOutcome, type JobSearchOutcome } from '../src/main/chat';
import { ChatStore } from '../src/main/db';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const DISPLAYED = [
  {
    id: 'job-frontend-pixelworks',
    title: 'Frontend Engineer',
    company: 'Pixel Works',
    url: 'https://jobs.example/pixel-works/frontend-engineer',
    source: 'jobpond',
    fit: { score: 91, matchedKeywords: ['react'] }
  },
  {
    id: 'job-backend-acme',
    title: 'Backend Engineer',
    company: 'Acme Corp',
    url: 'https://jobs.example/acme/backend-engineer',
    source: 'jobpond',
    fit: { score: 84 }
  },
  {
    id: 'job-fullstack-globex',
    title: 'Full Stack Developer',
    company: 'Globex',
    url: 'https://jobs.example/globex/full-stack-developer',
    source: 'jobpond',
    fit: { score: 77 }
  }
];

describe('#379 bridge: apply intent over displayed chat-search results', () => {
  it('"apply to the best ones" selects ALL displayed results, best-fit first', () => {
    const selected = selectDisplayedJobsForApply(DISPLAYED, {
      message: 'apply to the best ones'
    });
    expect(selected.map((j) => j.id)).toEqual([
      'job-frontend-pixelworks',
      'job-backend-acme',
      'job-fullstack-globex'
    ]);
  });

  it('"apply to that one" referencing a displayed job selects exactly that job', () => {
    const selected = selectDisplayedJobsForApply(DISPLAYED, {
      message: 'I like the Frontend Engineer at Pixel Works — apply to that one'
    });
    expect(selected.map((j) => j.id)).toEqual(['job-frontend-pixelworks']);
  });

  it('an explicit count ("the 2 best ones") selects the top-N displayed results', () => {
    const selected = selectDisplayedJobsForApply(DISPLAYED, {
      message: 'apply to the 2 best ones',
      count: 2
    });
    expect(selected.map((j) => j.id)).toEqual(['job-frontend-pixelworks', 'job-backend-acme']);
  });

  it('a company scope filters the displayed results', () => {
    const selected = selectDisplayedJobsForApply(DISPLAYED, {
      message: 'apply to the best ones only: Acme Corp',
      scope: { companies: ['Acme Corp'], excluded: [] }
    });
    expect(selected.map((j) => j.id)).toEqual(['job-backend-acme']);
  });

  it('excluded companies in the scope are never bridged', () => {
    const selected = selectDisplayedJobsForApply(DISPLAYED, {
      message: 'apply to the best ones, do not include Pixel Works',
      scope: { companies: [], excluded: ['Pixel Works'] }
    });
    expect(selected.map((j) => j.id)).toEqual(['job-backend-acme', 'job-fullstack-globex']);
  });

  it('rows without a valid http(s) url are dropped, not bridged', () => {
    const selected = selectDisplayedJobsForApply(
      [...DISPLAYED, { id: 'bad', title: 'Bad', company: 'X', url: 'javascript:alert(1)' }],
      { message: 'apply to the best ones' }
    );
    expect(selected.map((j) => j.id)).not.toContain('bad');
  });

  it('no displayed results → empty selection (nothing invented)', () => {
    const selected = selectDisplayedJobsForApply([], { message: 'apply to the best ones' });
    expect(selected).toEqual([]);
  });

  it('fresh-profile composition: empty queue + displayed results → non-empty plan', () => {
    // Mimics the index.ts applyIntent wiring: the queue is EMPTY (fresh
    // profile, nothing auto-enqueued), the chat search displayed results.
    const queuedRows: Array<{ job_id: string; title: string; company: string; fit_score?: number | null; state?: string; excluded?: number }> = [];
    const selected = selectDisplayedJobsForApply(DISPLAYED, { message: 'apply to the best ones' });
    for (const j of selected) {
      queuedRows.push({
        job_id: j.id,
        title: j.title,
        company: j.company,
        fit_score: j.fitScore,
        state: 'queued',
        excluded: 0
      });
    }
    const plan = buildPlanCard(queuedRows, 'guided');
    expect(plan.jobs.length).toBe(3);
    expect(plan.jobs[0].jobId).toBe('job-frontend-pixelworks');
  });
});

describe('#379 narration: empty plans explain themselves', () => {
  it('empty plan WITHOUT a scope says exactly why nothing could be planned', () => {
    const text = applyStartNarration({
      ok: true,
      started: false,
      queued: 0,
      pendingConfirmation: true,
      plan: buildPlanCard([], 'guided')
    });
    expect(text).not.toMatch(/here's the plan — 0 jobs/i);
    expect(text).toMatch(/nothing (is|was) queued/i);
    expect(text).toMatch(/search/i);
  });

  it('bridged outcome says the jobs came from the search results', () => {
    const outcome: ApplyStartOutcome = {
      ok: true,
      started: false,
      queued: 3,
      pendingConfirmation: true,
      bridgedFromSearch: 3,
      plan: buildPlanCard(
        DISPLAYED.map((j) => ({
          job_id: j.id,
          title: j.title,
          company: j.company,
          fit_score: (j.fit as { score: number }).score,
          state: 'queued',
          excluded: 0
        })),
        'guided'
      )
    };
    const text = applyStartNarration(outcome);
    expect(text).toMatch(/search results/i);
    expect(text).toMatch(/proceed/i);
  });
});

describe('#379 regression: #375 no-auto-enqueue guarantee holds', () => {
  it('a chat SEARCH turn alone still never produces a plan or queues anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-379-'));
    const store = await ChatStore.create(join(dir, 'test.db'));
    const conv = store.createConversation();
    const jobSearch = vi.fn(async (): Promise<JobSearchOutcome> => ({
      jobs: DISPLAYED.map((j) => ({ ...j, fit: { score: (j.fit as { score: number }).score } })),
      chatInitiated: true
    }));
    const applyIntent = vi.fn();
    const { plan } = await handleChatSend(store, conv.id, 'find me frontend roles', {
      onDelta: () => {},
      jobSearch,
      applyIntent
    } as never);
    expect(jobSearch).toHaveBeenCalledTimes(1);
    expect(applyIntent).not.toHaveBeenCalled();
    expect(plan).toBeNull();
    store.close();
  });
});
