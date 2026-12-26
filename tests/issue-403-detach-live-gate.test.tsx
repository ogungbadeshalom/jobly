// @vitest-environment jsdom
// Issue #403 (low): the "Detach" control stayed visible under unrelated new
// chat messages after the run ended. Fix: the Detach affordance (button and
// detached re-attach pill) only renders while the run is LIVE (main's control
// table, same gate the run indicator uses from #340). After run end the run
// cards collapse to their terminal summary without live controls.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

const ROWS: ApplicationRowView[] = [
  {
    job_id: 'j2',
    title: 'Senior Engineer',
    company: 'Mochi Health',
    url: '',
    source: '',
    state: 'submitted',
    error: ''
  },
  {
    job_id: 'j3',
    title: 'DevOps Engineer',
    company: 'SAIC',
    url: '',
    source: '',
    state: 'queued',
    error: ''
  }
];

function mountWithRun(live: boolean) {
  const queueListeners: Listener[] = [];
  const runChatListeners: Listener[] = [];
  helpers.__setApiOverride({
    getRunLive: () => Promise.resolve({ live }),
    onRunChat: (fn: Listener) => {
      runChatListeners.push(fn);
      return () => {};
    },
    onApplyQueue: (fn: Listener) => {
      queueListeners.push(fn);
      return () => {};
    },
    getApplyQueue: () => Promise.resolve(ROWS)
  });
  render(helpers.renderApp());
  return {
    fireQueue: (rows: unknown) => queueListeners.forEach((fn) => fn(rows)),
    fireRunChat: (r: unknown) => runChatListeners.forEach((fn) => fn(r))
  };
}

describe('issue #403: Detach control gated on run-live', () => {
  it('run live → Detach rendered (regression guard)', async () => {
    const { fireRunChat, fireQueue } = mountWithRun(true);
    await screen.findByTestId('empty-headline');
    fireRunChat({ runId: 'run-4', chatId: null });
    fireQueue(ROWS);
    expect(await screen.findByTestId('run-status-detach')).toBeTruthy();
  });

  it('run ends → Detach control no longer rendered', async () => {
    const { fireRunChat, fireQueue } = mountWithRun(false);
    await screen.findByTestId('empty-headline');
    fireRunChat({ runId: 'run-4', chatId: null });
    fireQueue(ROWS);
    // Cards collapse to their terminal summary; no live Detach control.
    expect(await screen.findByTestId('run-cards')).toBeTruthy();
    expect(screen.queryByTestId('run-detach')).toBeNull();
    expect(screen.queryByTestId('run-detach-pill')).toBeNull();
  });

  it('unrelated messages after run end do not resurrect the Detach control', async () => {
    const { fireRunChat, fireQueue } = mountWithRun(false);
    await screen.findByTestId('empty-headline');
    fireRunChat({ runId: 'run-4', chatId: null });
    fireQueue(ROWS);
    await screen.findByTestId('run-cards');
    // Unrelated chat activity re-broadcasts the (terminal) queue — the run is
    // still not live, so the control must stay gone.
    fireQueue(ROWS);
    expect(screen.queryByTestId('run-detach')).toBeNull();
    expect(screen.queryByTestId('run-detach-pill')).toBeNull();
  });
});
