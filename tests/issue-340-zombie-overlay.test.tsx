// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * Issue #340 defect B: a stale run overlay from a PREVIOUS session
 * ("Applying to jobs, 10 of 320") persisted across app relaunch even though
 * no run was live. Root cause: the mount-time queue load put recovered rows
 * into state, and any apply:queue broadcast flips runLive=true regardless of
 * whether a run is actually live (control table autopilot off). The overlay's
 * Stop then did nothing (no live run to stop).
 */

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

const row = (id: string, state: ApplicationRowView['state']): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: '',
  excluded: 0
});

const QUEUED_ROWS = [
  row('j1', 'failed'),
  row('j2', 'queued'),
  row('j3', 'queued')
];

describe('issue #340: stale run overlay must not survive relaunch', () => {
  it('a queue broadcast with NO live run (autopilot off) never opens the run overlay', async () => {
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      // Main reports run-live state at startup: no run live.
      getRunLive: () => Promise.resolve({ live: false }),
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      },
      // The mount-time queue load returns recovered rows (previous session).
      getApplyQueue: () => Promise.resolve(QUEUED_ROWS)
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    // A broadcast arrives (e.g. an exclusion toggle) while no run is live…
    await act(async () => {
      for (const fn of queueListeners) fn(QUEUED_ROWS);
    });
    // …and the stale "Applying to jobs" overlay must NOT appear.
    expect(screen.queryByRole('dialog', { name: 'Applying to jobs' })).toBeNull();
    expect(screen.queryByTestId('run-indicator')).toBeNull();
  });

  it('Stop still works when an overlay IS legitimately live: stopEntireRun clears runLive so the overlay closes', async () => {
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      getRunLive: () => Promise.resolve({ live: true }),
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      },
      // After stop, main broadcasts terminal rows + run-live=false.
      cancelAllApplications: () => Promise.resolve({ ok: true, cancelled: 1, skipped: 2 }),
      getApplyQueue: () => Promise.resolve(QUEUED_ROWS.map((r) => ({ ...r, state: 'cancelled' })))
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    await act(async () => {
      for (const fn of queueListeners) fn(QUEUED_ROWS);
    });
    const modal = await screen.findByRole('dialog', { name: 'Applying to jobs' });
    // Confirm-step Stop (issue #172).
    fireEvent.click(screen.getByLabelText('Stop entire run'));
    fireEvent.click(screen.getByLabelText('Confirm: stop everything'));
    // The overlay goes away even though rows remain (nothing left live).
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Applying to jobs' })).toBeNull());
    expect(modal).toBeTruthy();
    expect(helpers.__lastApiCall('cancelAllApplications')).toBeTruthy();
  });

  it('a live broadcast with autopilot ON still opens the overlay (regression guard)', async () => {
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      getRunLive: () => Promise.resolve({ live: true }),
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      },
      getApplyQueue: () => Promise.resolve([])
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    await act(async () => {
      for (const fn of queueListeners) fn(QUEUED_ROWS);
    });
    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
  });
});
