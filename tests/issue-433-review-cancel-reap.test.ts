import { describe, it, expect } from 'vitest';
import { maybeReapApplyBrowser } from '../src/main/apply-browser-teardown';

/**
 * Issue #433 (e2e-qa r16, MEDIUM): agent Chrome not reaped after a
 * review-gate cancel — 13 orphan chrome.exe processes under the QA
 * chrome-profile outlived the run, holding a filled REAL application form
 * (PII) open on the desktop after the user explicitly cancelled.
 *
 * The stop path (issue #366/#374 contract) tears the spawned browser down
 * via killApplyBrowser; the review-cancel and blocker-dismissal paths only
 * moved the row and never touched the browser. maybeReapApplyBrowser closes
 * that gap: when a job leaves awaiting-review via cancel — or a blocker-modal
 * dismissal resolves the run — the SAME teardown fires, but only when the
 * run actually drained: rows still queued/filling/awaiting-review/paused/
 * unknown-submit own the browser (the auto-advance reuses it for the next
 * job), so the reap fires exactly when nothing is left to process.
 */

const terminal = [
  { state: 'cancelled' },
  { state: 'failed' },
  { state: 'submitted' },
  { state: 'interview' }
];

describe('issue #433 — reap the agent browser when the run drains', () => {
  it('a drained run (all rows terminal) tears the browser down like stop does', () => {
    const killed: number[] = [];
    const reaped = maybeReapApplyBrowser({
      rows: terminal,
      kill: () => killed.push(1)
    });
    expect(reaped).toBe(true);
    expect(killed).toHaveLength(1);
  });

  it('an empty row list (run over) also reaps', () => {
    const killed: number[] = [];
    const reaped = maybeReapApplyBrowser({ rows: [], kill: () => killed.push(1) });
    expect(reaped).toBe(true);
    expect(killed).toHaveLength(1);
  });

  it('kills exactly once — one browser, one teardown', () => {
    const killed: number[] = [];
    maybeReapApplyBrowser({ rows: [{ state: 'cancelled' }], kill: () => killed.push(1) });
    maybeReapApplyBrowser({ rows: [{ state: 'cancelled' }], kill: () => killed.push(1) });
    expect(killed).toHaveLength(2); // two independent drained-run decisions
  });

  it('rows still queued own the browser (auto-advance reuses it) — no reap', () => {
    const killed: number[] = [];
    const reaped = maybeReapApplyBrowser({
      rows: [{ state: 'cancelled' }, { state: 'queued' }],
      kill: () => killed.push(1)
    });
    expect(reaped).toBe(false);
    expect(killed).toHaveLength(0);
  });

  it('rows still filling / awaiting-review / paused / unknown-submit block the reap', () => {
    const killed: number[] = [];
    for (const state of ['filling', 'awaiting-review', 'paused', 'unknown-submit']) {
      const reaped = maybeReapApplyBrowser({
        rows: [{ state }],
        kill: () => killed.push(1)
      });
      expect(reaped).toBe(false);
    }
    expect(killed).toHaveLength(0);
  });

  it('a terminal row mixed into active rows never triggers the reap', () => {
    const killed: number[] = [];
    const reaped = maybeReapApplyBrowser({
      rows: [{ state: 'submitted' }, { state: 'awaiting-review' }],
      kill: () => killed.push(1)
    });
    expect(reaped).toBe(false);
    expect(killed).toHaveLength(0);
  });
});
