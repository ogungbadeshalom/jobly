// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * Applications panel collapsed by default (user request): the side panel must
 * NOT be open on app start. It auto-opens only when the apply agent starts
 * filling a job (a row transitions into `filling`), and stays collapsed
 * otherwise â€” collapsing it must persist until the next filling transition.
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

function captureQueueListener(): (rows: unknown) => void {
  let listener: (rows: unknown) => void = () => {};
  __setApiOverride({
    onApplyQueue: (cb: (rows: unknown) => void) => {
      listener = cb;
      return () => {};
    },
    getApplyQueue: () => Promise.resolve([])
  });
  return (rows: unknown) => act(() => listener(rows));
}

describe('Applications panel collapsed by default', () => {
  it('is collapsed on app start â€” no Applications heading visible', async () => {
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    expect(screen.queryByText('Start applying')).toBeNull();
  });

  it('queued-only queue updates do NOT open the panel', async () => {
    const push = captureQueueListener();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'queued')]);
    expect(screen.queryByText('Start applying')).toBeNull();
  });

  it('opens when a row transitions into filling', async () => {
    const push = captureQueueListener();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'queued')]);
    expect(screen.queryByText('Start applying')).toBeNull();
    push([row('j1', 'filling')]);
    expect(screen.getByText('Applications')).toBeTruthy();
    // Issue #102: the run progress modal also shows the row title — the
    // panel and the modal each render one instance.
    expect(screen.getAllByText('Job j1').length).toBeGreaterThan(0);
  });

  it('stays collapsed after the user collapses it â€” no re-open on further updates', async () => {
    const push = captureQueueListener();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'filling')]);
    expect(screen.getByText('Applications')).toBeTruthy();
    // user collapses the panel
    fireEvent.click(screen.getByRole('button', { name: "Collapse applications panel" }));
    expect(screen.queryByText('Start applying')).toBeNull();
    // subsequent queue updates for the same filling run must not reopen it
    push([row('j1', 'filling'), row('j2', 'queued')]);
    expect(screen.queryByText('Start applying')).toBeNull();
  });

  it('expand button re-opens the panel after the user collapses it (v15-1)', async () => {
    const push = captureQueueListener();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'filling')]);
    expect(screen.getByText('Applications')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Collapse applications panel" }));
    expect(screen.queryByText('Start applying')).toBeNull();
    // the collapsed affordance itself must reopen the panel when clicked
    fireEvent.click(screen.getByRole('button', { name: /expand applications panel/i }));
    expect(screen.getByText('Applications')).toBeTruthy();
    expect(screen.getAllByText('Job j1').length).toBeGreaterThan(0);
  });

  it('re-opens on the NEXT filling transition after being collapsed', async () => {
    const push = captureQueueListener();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'filling')]);
    fireEvent.click(screen.getByRole('button', { name: "Collapse applications panel" }));
    expect(screen.queryByText('Start applying')).toBeNull();
    // next agent run: a second job starts filling
    push([row('j1', 'submitted'), row('j2', 'filling')]);
    expect(screen.getByText('Applications')).toBeTruthy();
  });
});
