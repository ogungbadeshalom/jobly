// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';
import { groupQueue, SECTION_ORDER } from '../src/renderer/apply-groups';
import { ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * Issue #551 slice 4 — the two Analytics display gaps (r47 Axis 4).
 *
 * Gap A, the 58-vs-12 denominator: the Applications panel's "Failed &
 * skipped" section counted user-excluded rows AND cancelled rows as
 * failures (58), while the Analytics page's Failed tile showed the real 12
 * — two different denominators side by side. Contract: the failed section
 * is EXACTLY state=failed (its count reconciles with the analytics tile);
 * everything the analytics does not count as failed (skipped, cancelled,
 * excluded) moves to its own "Skipped & won't apply" section.
 *
 * Gap B, the stale "Last run" header: getRunOutcomes was fetched ONCE on
 * mount and never again, so the header kept showing the previous session's
 * ledger ("9 failed 32 skipped 5 cancelled") after new runs. Contract: the
 * ledger counts re-fetch on every apply:queue broadcast (the same state
 * change that appends to the ledger).
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

const grow = (
  id: string,
  state: ApplicationRowView['state'],
  excluded = 0
): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: '',
  excluded
});

describe('#551 gap A: the failed section reconciles with the analytics tile', () => {
  it('section order is Active → Completed → Failed → Skipped & won\'t apply', () => {
    expect(SECTION_ORDER).toEqual(['active', 'completed', 'failed', 'stopped']);
    const groups = groupQueue([
      grow('a', 'queued'),
      grow('s', 'submitted'),
      grow('f', 'failed')
    ]);
    expect(groups.map((g) => g.key)).toEqual(['active', 'completed', 'failed', 'stopped']);
  });

  it('the failed section holds EXACTLY state=failed rows', () => {
    const groups = groupQueue([
      grow('f1', 'failed'),
      grow('f2', 'failed'),
      grow('c', 'cancelled'),
      grow('x', 'queued', 1),
      grow('sk', 'skipped')
    ]);
    const failed = groups.find((g) => g.key === 'failed');
    expect(failed?.rows.map((r) => r.job_id)).toEqual(['f1', 'f2']);
    expect(failed?.label).toBe('Failed');
  });

  it('cancelled rows are not counted as failures', () => {
    const groups = groupQueue([grow('c', 'cancelled')]);
    expect(groups.find((g) => g.key === 'failed')?.rows).toEqual([]);
    expect(groups.find((g) => g.key === 'stopped')?.rows.map((r) => r.job_id)).toEqual(['c']);
  });

  it('excluded rows live in Skipped & won\'t apply, not in Failed', () => {
    const groups = groupQueue([grow('x', 'queued', 1), grow('q', 'queued')]);
    expect(groups.find((g) => g.key === 'active')?.rows.map((r) => r.job_id)).toEqual(['q']);
    expect(groups.find((g) => g.key === 'stopped')?.rows.map((r) => r.job_id)).toEqual(['x']);
  });

  it('skipped-state rows are not counted as failures', () => {
    const groups = groupQueue([grow('sk', 'skipped')]);
    expect(groups.find((g) => g.key === 'failed')?.rows).toEqual([]);
    expect(groups.find((g) => g.key === 'stopped')?.rows.map((r) => r.job_id)).toEqual(['sk']);
  });

  it('the stopped section is collapsed by default like the failed one', () => {
    const groups = groupQueue([grow('x', 'queued', 1)]);
    expect(groups.find((g) => g.key === 'stopped')?.collapsedByDefault).toBe(true);
  });
});

describe('#551 gap B: the Last-run header goes live', () => {
  it('re-fetches the ledger counts when an apply:queue broadcast arrives', async () => {
    const queueListeners: Array<(rows: unknown) => void> = [];
    let outcomesCalls = 0;
    __setApiOverride({
      getRunOutcomes: () => {
        outcomesCalls += 1;
        return Promise.resolve({ submitted: 0, failed: 12, skipped: 32, cancelled: 5, corrected: 0 });
      },
      onApplyQueue: (cb: (rows: unknown) => void) => {
        queueListeners.push(cb);
        return () => {};
      },
      getApplyQueue: () => Promise.resolve([])
    });
    render(renderApp());
    await waitFor(() => expect(outcomesCalls).toBeGreaterThan(0));
    const afterMount = outcomesCalls;
    // A run finishes a row → main broadcasts apply:queue → the header must
    // re-read the ledger (r47: it kept the previous session's counts).
    queueListeners.at(-1)?.([
      { job_id: 'j1', state: 'failed', title: 'T', company: 'C', url: 'https://x/', source: 's', error: '' }
    ]);
    await waitFor(() => expect(outcomesCalls).toBeGreaterThan(afterMount));
  });
});
