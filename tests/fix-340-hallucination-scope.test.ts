import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import { parseJobScope } from '../src/main/intent-router';
import { buildPlanCard } from '../src/main/apply-plan';
import { SYSTEM_PROMPT } from '../src/main/system-prompt';

/**
 * Issue #340 defects 1-2:
 *  (1) the assistant HALLUCINATED tool execution — narrated "✅ submitted" /
 *      "[runs the apply tool…]" in plain text when no tool ever ran.
 *  (2) job scope in apply commands was IGNORED — "apply to the 2 mock jobs
 *      only: Acme Corp and Pixel Works" produced a whole-queue plan.
 */

// Mock-queue rows mirroring the QA session fixtures (issue #340 body).
const rows = [
  { job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 },
  { job_id: 'j2', title: 'Pixel Artist', company: 'Pixel Works', fit_score: 88, state: 'queued', excluded: 0 },
  { job_id: 'j3', title: 'Backend', company: 'Red Cell Partners', fit_score: 84, state: 'queued', excluded: 0 },
  { job_id: 'j4', title: 'Full-stack', company: 'Evlo AI', fit_score: 70, state: 'queued', excluded: 0 }
];

describe('parseJobScope (defect 2 — scope extraction)', () => {
  it('extracts the "only" companies from the QA repro phrasing', () => {
    const scope = parseJobScope('apply to the 2 mock jobs only: Acme Corp and Pixel Works');
    expect(scope).not.toBeNull();
    expect(scope!.companies.map((c) => c.toLowerCase())).toEqual(['acme corp', 'pixel works']);
    expect(scope!.excluded).toEqual([]);
  });

  it('extracts "only X and Y" without a colon', () => {
    const scope = parseJobScope('apply to Acme Corp and Pixel Works only');
    expect(scope!.companies.map((c) => c.toLowerCase())).toEqual(['acme corp', 'pixel works']);
  });

  it('extracts "do not include" exclusions', () => {
    const scope = parseJobScope('apply to the best-fit jobs, but do not include Red Cell Partners or Evlo AI');
    expect(scope!.companies).toEqual([]);
    expect(scope!.excluded.map((c) => c.toLowerCase())).toEqual(['red cell partners', 'evlo ai']);
  });

  it('returns null when no scope phrasing is present', () => {
    expect(parseJobScope('apply to the best-fit jobs in my queue')).toBeNull();
    expect(parseJobScope('apply to jobs for me')).toBeNull();
  });
});

describe('buildPlanCard company scope (defect 2 — filtered plan)', () => {
  it('"only: Acme Corp and Pixel Works" plans EXACTLY those jobs, not the whole queue', () => {
    const scope = parseJobScope('apply to the 2 mock jobs only: Acme Corp and Pixel Works');
    const plan = buildPlanCard(rows, 'guided', { companies: scope!.companies });
    expect(plan.jobs).toHaveLength(2);
    expect(plan.jobs.map((j) => j.company).sort()).toEqual(['Acme Corp', 'Pixel Works']);
  });

  it('"do not include X or Y" plans the queue minus the named companies', () => {
    const scope = parseJobScope('do not include Red Cell Partners or Evlo AI');
    const plan = buildPlanCard(rows, 'guided', { excludedCompanies: scope!.excluded });
    expect(plan.jobs.map((j) => j.company).sort()).toEqual(['Acme Corp', 'Pixel Works']);
  });

  it('a count AND a scope combine (scope first, then top-N fit)', () => {
    const plan = buildPlanCard(rows, 'guided', { companies: ['Acme Corp', 'Pixel Works', 'Evlo AI'], count: 2 });
    expect(plan.jobs.map((j) => j.company)).toEqual(['Acme Corp', 'Pixel Works']);
  });

  it('no scope = the whole queue (unchanged behavior)', () => {
    const plan = buildPlanCard(rows, 'guided');
    expect(plan.jobs).toHaveLength(4);
  });

  it('scope naming no queued company plans nothing', () => {
    const plan = buildPlanCard(rows, 'guided', { companies: ['Nonexistent Inc'] });
    expect(plan.jobs).toHaveLength(0);
  });
});

describe('defect 1 — the assistant never narrates tool execution it did not perform', () => {
  it('the system prompt carries an explicit no-fabricated-tool-narration rule', () => {
    expect(SYSTEM_PROMPT).toMatch(/never (narrate|claim|write|describe).{0,80}(tool|action|execut)/i);
    // The old few-shot examples TAUGHT the hallucination pattern: fabricated
    // results ("I found 12 matches") and fake inline tool tags. They must go.
    expect(SYSTEM_PROMPT).not.toMatch(/I found 12 matches/);
    expect(SYSTEM_PROMPT).not.toMatch(/\[calls the job search tool[^]]*I found/);
  });

  it('a scoped apply command routes to the real apply handler (never to the LLM)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-340-scope-route-'));
    dirs.push(dir);
    const store = await ChatStore.create(join(dir, 'test.db'));
    const conv = store.createConversation();
    const applyIntent = vi.fn(async () => ({ ok: true, started: false, queued: 2, pendingConfirmation: true }));
    const { assistant } = await handleChatSend(store, conv.id, 'apply to the 2 mock jobs only: Acme Corp and Pixel Works', {
      onDelta: () => {},
      applyIntent,
      jobSearch: async () => ({ jobs: [] })
    } as never);
    // The deterministic path ran — the reply is the plan narration, produced
    // by a real handler, not free-form LLM text that can invent a "✅ submitted".
    expect(applyIntent).toHaveBeenCalledTimes(1);
    expect(assistant.content).toMatch(/plan|proceed/i);
    store.close();
  });
});
