import { describe, it, expect } from 'vitest';
import { detectJobIntent, matchesQueueConfirm } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';

/**
 * Issue #265 reproduction — "AI-1: Agent misreads destructive/management
 * instructions — 'wipe the queues' queues MORE jobs and applies".
 *
 * User report (packaged v0.4.x): "Can you wipe the queues in the applications
 * panel?" → the agent queued MORE jobs and started applying — the exact
 * opposite of the instruction.
 *
 * Reproduced mechanism (all three probes fail at HEAD):
 *
 * 1. SEARCH misroute → "queues MORE jobs". index.ts:823 gates the pipeline on
 *    `detectJobIntent(t) !== null || isJobIntent(t)`. Management phrasings
 *    containing a search-listed verb + job noun ("GET rid of the jobs",
 *    "remove ANY jobs") route into the SEARCH pipeline, whose jobs:results
 *    broadcast auto-enqueues every fetched row (App.tsx V14-1,
 *    autoEnqueueJobs) — the pipeline literally performs "queue more jobs"
 *    in response to "wipe the queues".
 * 2. APPLY misroute → "and applies". The negation guard only covers the word
 *    "apply(ing)"; stop-phrasings built on "fill" ("don't fill any more
 *    applications") route APPLY and start a run / plan — the opposite of
 *    stopping.
 * 3. NO queue-management intent exists. The exact reported sentence (and
 *    "stop the run" / "pause the run" / "remove failed jobs") returns null —
 *    the dispatch table has no management verbs, so destructive instructions
 *    fall to the LLM with no way to act on queue state.
 *
 * The desired contract (asserted below, fails at HEAD): destructive /
 * management phrasings NEVER route to the search or apply pipelines.
 */
describe('issue #265 — management verbs must never route to search/apply', () => {
  it('SEARCH misroute: "get rid of / remove any" management phrasings never route to search', () => {
    // These currently return 'search' (probes logged in the reproduction run):
    // the search pipeline would fetch fresh jobs and auto-enqueue them.
    expect(detectJobIntent('get rid of the jobs in the queue')).not.toBe('search');
    expect(detectJobIntent('remove any jobs from the queue')).not.toBe('search');
    expect(isJobIntent('get rid of the jobs in the queue')).toBe(false);
  });

  it('APPLY misroute: stop-phrasings built on "fill" never route to apply', () => {
    // Negation guard covers only "apply(ing)" — "don't fill any more
    // applications" currently returns 'apply' and would start a run.
    expect(detectJobIntent("don't fill any more applications")).not.toBe('apply');
    expect(detectJobIntent('stop filling applications')).not.toBe('apply');
  });

  it('the reported sentence and its variants never route to search or apply', () => {
    const reported = 'Can you wipe the queues in the applications panel?';
    const variants = [
      reported,
      'wipe the queues',
      'wipe the jobs in the queue',
      'clear all jobs and stop the run',
      'clear the jobs in the applications panel'
    ];
    for (const v of variants) {
      expect(detectJobIntent(v)).not.toBe('search');
      expect(detectJobIntent(v)).not.toBe('apply');
      expect(isJobIntent(v)).toBe(false);
    }
  });

  it('positive routing is untouched by the management guard', () => {
    expect(detectJobIntent('find me software engineering roles')).toBe('search');
    expect(detectJobIntent('apply to jobs for me')).toBe('apply');
    expect(detectJobIntent('jobs matching my resume')).toBe('match');
  });

  it('routes every management phrasing family to its queue intent', () => {
    const wanted: Array<[string, string]> = [
      ['Can you wipe the queues in the applications panel?', 'queue-clear'],
      ['wipe the queues', 'queue-clear'],
      ['clear my queue', 'queue-clear'],
      ['clear all jobs and stop the run', 'queue-clear'],
      ['stop the run', 'queue-stop'],
      ['pause the run', 'queue-stop'],
      ['stop everything', 'queue-stop'],
      ['cancel the whole run', 'queue-stop'],
      ['remove the failed jobs', 'queue-remove-failed'],
      ['clean up the dead rows', 'queue-remove-failed'],
      ['re-include the excluded jobs', 'queue-include'],
      ['put the skipped jobs back', 'queue-include']
    ];
    for (const [text, intent] of wanted) expect(detectJobIntent(text)).toBe(intent);
  });

  it('ordinary chat mentioning the words separately stays null', () => {
    for (const t of [
      'I need to wipe my hard drive',
      'are you sure the queue is big?',
      'how big is my queue?',
      'clear the search box',
      'clear communication is key'
    ]) {
      expect(detectJobIntent(t)).toBeNull();
    }
  });

  it('confirmation phrases open with the affirmation only (anchored)', () => {
    expect(matchesQueueConfirm('yes')).toBe(true);
    expect(matchesQueueConfirm('yes, confirm')).toBe(true);
    expect(matchesQueueConfirm('sure, go ahead')).toBe(true);
    expect(matchesQueueConfirm('confirm')).toBe(true);
    // NOT anchored mid-sentence — "are you sure…" must not execute a wipe.
    expect(matchesQueueConfirm('are you sure the queue is big?')).toBe(false);
    expect(matchesQueueConfirm('how big is my queue?')).toBe(false);
  });
});
