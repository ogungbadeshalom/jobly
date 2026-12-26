// @vitest-environment jsdom
// Phase 1 final batch: Detach pill + Windows notifications for needs-you
// moments + reviewBeforeSubmit UI verification.
// Design: docs/design-proposals.md §C-Hybrid step 5 (2026-12-21).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';
import { RunDetachPill, runCounts } from '../src/renderer/RunCard';
import { shouldNotifyRunNeedsYou, runNeedsYouBody } from '../src/main/notify';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

const row = (over: Partial<ApplicationRowView>): ApplicationRowView => ({
  job_id: 'j1',
  title: 'Senior Engineer',
  company: 'Acme Corp',
  url: '',
  source: '',
  state: 'queued',
  error: '',
  ...over
});

describe('detach pill', () => {
  it('shows run number, live X/Y counts and re-attach affordance', () => {
    const onAttach = vi.fn();
    render(
      <RunDetachPill runId="run-4" done={3} total={20} paused={false} onAttach={onAttach} />
    );
    const pill = screen.getByTestId('run-detach-pill');
    expect(pill.textContent).toContain('Run #4');
    expect(pill.textContent).toContain('running in background');
    expect(pill.textContent).toContain('3/20');
    expect(pill.textContent).toContain('tap to re-attach');
    fireEvent.click(pill);
    expect(onAttach).toHaveBeenCalledTimes(1);
  });

  it('shows paused state on relaunch mid-run (pause-on-close)', () => {
    render(<RunDetachPill runId="run-4" done={2} total={5} paused onAttach={() => {}} />);
    expect(screen.getByTestId('run-detach-pill').textContent).toContain('paused');
    expect(screen.getByTestId('run-detach-pill').textContent).not.toContain('running');
  });

  it('derives live counts from the queue broadcast (done vs total)', () => {
    const rows = [
      row({ job_id: 'a', state: 'submitted' }),
      row({ job_id: 'b', state: 'failed' }),
      row({ job_id: 'c', state: 'filling' }),
      row({ job_id: 'd', state: 'queued' })
    ];
    expect(runCounts(rows as ApplicationRowView[])).toEqual({ done: 2, total: 4, paused: false });
  });

  it('paused rows flip the pill to paused state', () => {
    const rows = [row({ job_id: 'a', state: 'paused' }), row({ job_id: 'b', state: 'queued' })];
    expect(runCounts(rows as ApplicationRowView[]).paused).toBe(true);
  });
});

describe('detach wiring in App', () => {
  const ROWS = [
    row({ job_id: 'j2', company: 'Mochi Health', state: 'filling' }),
    row({ job_id: 'j3', company: 'SAIC', state: 'queued' })
  ];

  function mountWithRun(extra: Parameters<typeof helpers.__setApiOverride>[0] = {}) {
    const queueListeners: Listener[] = [];
    const runChatListeners: Listener[] = [];
    helpers.__setApiOverride({
      ...extra,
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
    const utils = render(helpers.renderApp());
    return {
      utils,
      fireQueue: (rows: unknown) => queueListeners.forEach((fn) => fn(rows)),
      fireRunChat: (r: unknown) => runChatListeners.forEach((fn) => fn(r))
    };
  }

  it('[Detach] collapses the run-status card to the pill; tapping re-attaches', async () => {
    const { utils, fireQueue, fireRunChat } = mountWithRun();
    await screen.findByTestId('empty-headline');
    fireRunChat({ runId: 'run-4', chatId: null });
    fireQueue(ROWS);
    expect(await screen.findByTestId('run-status-card')).toBeTruthy();
    fireEvent.click(screen.getByTestId('run-status-detach'));
    expect(screen.queryByTestId('run-status-card')).toBeNull();
    const pill = screen.getByTestId('run-detach-pill');
    expect(pill.textContent).toContain('Run #4');
    expect(pill.textContent).toContain('2'); // live counts from the broadcast
    fireEvent.click(pill);
    expect(screen.getByTestId('run-status-card')).toBeTruthy();
    expect(utils.container.textContent).not.toContain('tap to re-attach');
  });

  it('a blocker arriving while detached reports run-attached=false to main', async () => {
    const attachedReports: boolean[] = [];
    const { fireQueue, fireRunChat } = mountWithRun({
      setRunAttached: (v: boolean) => {
        attachedReports.push(v);
        return undefined;
      }
    });
    await screen.findByTestId('empty-headline');
    fireRunChat({ runId: 'run-4', chatId: null });
    fireQueue(ROWS);
    // runChat/queue state flushes in a microtask outside act — await the
    // card's Detach affordance before clicking (findByTestId polls).
    fireEvent.click(await screen.findByTestId('run-status-detach'));
    await waitFor(() => expect(attachedReports[attachedReports.length - 1]).toBe(false));
  });

  it('notification click → apply:reattach re-attaches the pill', async () => {
    let reattach: (() => void) | null = null;
    const { fireQueue, fireRunChat } = mountWithRun({
      onReattach: (fn: () => void) => {
        reattach = fn;
        return () => {};
      }
    });
    await screen.findByTestId('empty-headline');
    fireRunChat({ runId: 'run-4', chatId: null });
    fireQueue(ROWS);
    fireEvent.click(await screen.findByTestId('run-status-detach'));
    expect(screen.getByTestId('run-detach-pill')).toBeTruthy();
    reattach?.();
    // onReattach flips runDetached in a microtask outside act — await the
    // card's return (findByTestId polls) instead of a sync getByTestId.
    expect(await screen.findByTestId('run-status-card')).toBeTruthy();
  });
});

describe('needs-you Windows notifications (main-process gate)', () => {
  it('fires only while detached (suppressed when the card is attached/visible)', () => {
    expect(shouldNotifyRunNeedsYou(false)).toBe(true);
    expect(shouldNotifyRunNeedsYou(true)).toBe(false);
  });

  it('builds the "Run #N needs you: <reason>" body', () => {
    expect(runNeedsYouBody('run-7', 'CAPTCHA needs solving')).toBe('Run #7 needs you: CAPTCHA needs solving');
  });
});
