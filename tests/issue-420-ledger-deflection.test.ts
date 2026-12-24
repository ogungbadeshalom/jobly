// Issue #420 (LOW, gap 2): "apply to the FrontEnd Engineer at Robin Radar"
// — the job lives in the Applications ledger in FAILED state, NOT queued —
// got a generic how-to reply ("use 'apply to the jobs in my queue'") instead
// of acknowledging its state, and the narration asserted the job would be
// worked through when nothing was queued for it.
//
// Fix contract (state-aware apply intent over ledger jobs):
//  - failed ledger job named  → deflect: "failed earlier — retry it from the
//    Applications ledger, or say 'plan it fresh' and I'll re-queue just that
//    one"; never a generic how-to, never an inclusion claim.
//  - queued ledger job named  → plan exactly that row (the #387 named pick,
//    ledger edition — 1-job plan).
//  - terminal ledger job named (submitted/interview/cancelled) → say so;
//    nothing is re-applied.
//  - exclusions are still things to LEAVE OUT (#390/#397), never a named
//    ledger lookup.
import { describe, it, expect, vi } from 'vitest';
import { matchLedgerReference } from '../src/main/apply-bridge';
import {
  applyStartNarration,
  ensureActOrAsk,
  isActOrAskCompliant,
  handlerNarrationCorpus
} from '../src/main/chat';

const LEDGER = [
  { job_id: 'job-robin-radar', title: 'FrontEnd Engineer', company: 'Robin Radar', state: 'failed', error: 'captcha', excluded: 0 },
  { job_id: 'job-queued-1', title: 'Backend Engineer', company: 'Acme Corp', state: 'queued', excluded: 0 },
  { job_id: 'job-submitted-1', title: 'Data Analyst', company: 'Globex', state: 'submitted', excluded: 0 },
  { job_id: 'job-excluded-1', title: 'Barista', company: 'Brew & Co', state: 'queued', excluded: 1 }
];

describe('#420 matchLedgerReference: named ledger rows, state included', () => {
  it('the repro: a named FAILED ledger job is matched with its state', () => {
    const ref = matchLedgerReference(LEDGER, 'apply to the FrontEnd Engineer at Robin Radar');
    expect(ref.referenced).toBe(true);
    expect(ref.matched.map((j) => j.job_id)).toEqual(['job-robin-radar']);
    expect(ref.matched[0].state).toBe('failed');
  });

  it('a generic queue-wide apply matches NO ledger row (whole-queue behavior untouched)', () => {
    for (const msg of [
      'apply to the jobs in my queue',
      'apply to the best ones',
      'apply to all of them'
    ]) {
      const ref = matchLedgerReference(LEDGER, msg);
      expect(ref.matched).toEqual([]);
      expect(ref.referenced).toBe(false);
    }
  });

  it('an exclusion clause is never a named ledger lookup (#390/#397 regressions)', () => {
    const ref = matchLedgerReference(LEDGER, 'apply to the queued jobs except Acme Corp');
    expect(ref.matched).toEqual([]);
    expect(ref.referenced).toBe(false);
  });

  it('a queued ledger job is matched so it can be planned as one job', () => {
    const ref = matchLedgerReference(LEDGER, 'apply to the Backend Engineer at Acme Corp');
    expect(ref.matched.map((j) => j.job_id)).toEqual(['job-queued-1']);
  });
});

describe('#420 narration: state-aware, never a false inclusion claim', () => {
  it('a failed ledger job is deflected with the retry / "plan it fresh" path', () => {
    const narration = applyStartNarration({
      ok: true,
      started: false,
      queued: 0,
      ledgerJob: { title: 'FrontEnd Engineer', company: 'Robin Radar', state: 'failed' }
    });
    expect(narration).toMatch(/failed earlier/i);
    expect(narration).toMatch(/plan it fresh/i);
    expect(narration).toMatch(/Applications ledger/i);
    // the old generic dead-end and any inclusion claim are gone
    expect(narration).not.toMatch(/apply to the jobs in my queue/i);
    expect(narration).not.toMatch(/started applying|working through/i);
    expect(isActOrAskCompliant(narration)).toBe(true);
  });

  it('a submitted (terminal) ledger job is not re-applied and not planned', () => {
    const narration = applyStartNarration({
      ok: true,
      started: false,
      queued: 0,
      ledgerJob: { title: 'Data Analyst', company: 'Globex', state: 'submitted' }
    });
    expect(narration).toMatch(/submitted/i);
    expect(narration).not.toMatch(/working through/i);
    expect(isActOrAskCompliant(narration)).toBe(true);
  });

  it('re-queueing a failed job fresh narrates what actually happened', () => {
    const narration = applyStartNarration({
      ok: true,
      started: false,
      queued: 1,
      pendingConfirmation: true,
      requeuedFailed: 1
    });
    expect(narration).toMatch(/re-queued/i);
    expect(narration).toMatch(/Proceed/i);
    expect(isActOrAskCompliant(ensureActOrAsk(narration))).toBe(true);
  });

  it('the narration corpus lint still passes with the new entries', () => {
    for (const entry of handlerNarrationCorpus()) {
      expect(isActOrAskCompliant(entry.text, entry.result)).toBe(true);
    }
  });
});
