// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * C-Hybrid redesign, flow step 1 (docs/design-proposals.md): the app opens
 * STRAIGHT to chat. NO modal at launch. The old behavior leaked panel/run
 * machinery at startup: a durable queue with rows from a previous session
 * derived a 'complete'/'running' run view and popped the "Applying to jobs"
 * modal before the user did anything. A run modal may only appear when a run
 * is actually live in THIS session (a live apply:queue broadcast).
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

const row = (id: string, state: ApplicationRowView['state']): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: ''
});

describe('startup: no modal at app launch (flow step 1)', () => {
  it('a completed queue from a previous session does NOT pop the run modal at launch', async () => {
    __setApiOverride({
      getApplyQueue: () =>
        Promise.resolve([row('j1', 'submitted'), row('j2', 'failed')])
    });
    render(renderApp());
    // Chat is up…
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    // …and no run modal of any phase is showing.
    expect(screen.queryByRole('dialog', { name: 'Applying to jobs' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Application run complete' })).toBeNull();
    expect(screen.queryByTestId('run-indicator')).toBeNull();
  });

  it('an interrupted (filling) queue from a previous session does NOT pop the run modal either', async () => {
    __setApiOverride({
      getApplyQueue: () => Promise.resolve([row('j1', 'failed'), row('j2', 'queued')])
    });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    expect(screen.queryByRole('dialog', { name: 'Applying to jobs' })).toBeNull();
  });
});
