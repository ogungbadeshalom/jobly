// @vitest-environment jsdom
// Issue #367: the "Searching job feeds ▸" activity row stays in the chat
// forever — even after the search completed and even after `stop`. Contract:
//
//  1. search completes → the started row resolves (collapsed, ✓)
//  2. search fails → the row resolves to failed
//  3. the user stops the run → every still-running chat activity row is
//     removed and a late event from the same (dead) execution never
//     resurrects it.
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

const RUNNING_SEARCH = {
  executionId: 'search-1-1000',
  type: 'started',
  timestamp: 1000,
  operation: 'searchJobFeeds',
  humanReadable: 'Searching job feeds',
  status: 'running'
};

async function mountWithActivity(activityListeners: Listener[], stopListeners: Listener[], snapshot: unknown[]) {
  helpers.__setApiOverride({
    getAgentActivitySnapshot: () => Promise.resolve(snapshot),
    onAgentActivity: (fn: Listener) => {
      activityListeners.push(fn);
      return () => {};
    },
    onRunStopped: (fn: () => void) => {
      stopListeners.push(fn);
      return () => {};
    }
  });
  render(helpers.renderApp());
  await screen.findByTestId('empty-headline');
  // Enter a conversation the way the user does — search activity events are
  // scoped `search-<conversationId>-…` and only render for the active chat.
  fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'find jobs' } });
  fireEvent.click(screen.getByTestId('composer-send'));
  await screen.findByText('ok');
}

describe('issue #367: stale Searching job feeds row', () => {
  it('a completion event for the search resolves the running row (✓, not stuck running)', async () => {
    const activityListeners: Listener[] = [];
    const stopListeners: Listener[] = [];
    await mountWithActivity(activityListeners, stopListeners, [RUNNING_SEARCH]);
    expect(await screen.findByText('Searching job feeds')).toBeTruthy();

    // main pairs the started row with its completion and rebroadcasts it
    for (const fn of activityListeners)
      fn({ ...RUNNING_SEARCH, type: 'tool_completed', status: 'completed', detail: '12 matching roles', durationMs: 4000 });

    // The collapsed line resolves to "Done in …" — no live pulsing row left.
    const line = await screen.findByText(/Done in/);
    expect(line).toBeTruthy();
    expect(screen.queryByText('Searching job feeds')).toBeNull();
  });

  it('a failure event resolves the row to failed (never stuck running)', async () => {
    const activityListeners: Listener[] = [];
    const stopListeners: Listener[] = [];
    await mountWithActivity(activityListeners, stopListeners, [RUNNING_SEARCH]);
    for (const fn of activityListeners)
      fn({ ...RUNNING_SEARCH, type: 'failed', status: 'failed', detail: 'job feed unreachable' });
    expect(await screen.findByText(/Failed: job feed unreachable/)).toBeTruthy();
  });

  it('stop removes the running row and late events for that execution cannot resurrect it', async () => {
    const activityListeners: Listener[] = [];
    const stopListeners: Listener[] = [];
    await mountWithActivity(activityListeners, stopListeners, [
      RUNNING_SEARCH,
      { ...RUNNING_SEARCH, operation: 'scoreJobs', status: 'completed', humanReadable: 'Matching jobs to your resume' }
    ]);
    expect(await screen.findByText('Searching job feeds')).toBeTruthy();

    for (const fn of stopListeners) fn();

    // running row gone — the collapsed line flips to its terminal state
    // ("Done in …"), no pulsing live row remains
    expect(await screen.findByText(/Done in/)).toBeTruthy();
    expect(screen.queryByText('Searching job feeds')).toBeNull();

    // a late rebroadcast from the dead execution must not resurrect the row
    for (const fn of activityListeners) fn({ ...RUNNING_SEARCH, timestamp: 2000, status: 'running' });
    expect(screen.queryByText('Searching job feeds')).toBeNull();
    expect(screen.getByText(/Done in/)).toBeTruthy();
  });
});
