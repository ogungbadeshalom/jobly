// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';
import type { ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * v0.4.0: Applications is a sidebar tab in the same strip as Analytics and
 * Inbox watch. It is hidden on app start (Chat is active), auto-selects on a
 * filling transition, and switching to Chat minimizes it without losing state.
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

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [],
  unmapped: [],
  screenshot: null,
  unansweredRequired: []
};

function captureListeners() {
  let queueFn: (rows: unknown) => void = () => {};
  let reviewFn: (payload: unknown) => void = () => {};
  __setApiOverride({
    onApplyQueue: (cb: (rows: unknown) => void) => {
      queueFn = cb;
      return () => {};
    },
    onApplyReview: (cb: (payload: unknown) => void) => {
      reviewFn = cb;
      return () => {};
    },
    getApplyQueue: () => Promise.resolve([])
  });
  return {
    push: (rows: unknown) => act(() => queueFn(rows)),
    review: (p: unknown) => act(() => reviewFn(p))
  };
}

describe('Applications tab visibility', () => {
  it('is hidden on app start — Chat is the active view', async () => {
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
    expect(screen.getByTestId('applications-view').hidden).toBe(true);
  });

  it('queued-only queue updates do NOT switch away from Chat', async () => {
    const { push } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'queued')]);
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
    expect(screen.getByTestId('applications-view').hidden).toBe(true);
  });

  it('selects Applications when a row transitions into filling', async () => {
    const { push } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'queued')]);
    expect(screen.getByTestId('applications-view').hidden).toBe(true);
    push([row('j1', 'filling')]);
    expect(screen.getByTestId('applications-view').hidden).toBe(false);
    expect(screen.getByTestId('chat-view').hidden).toBe(true);
    expect(screen.getAllByText('Job j1').length).toBeGreaterThan(0);
  });

  it('stays on Chat after the user switches back during a filling run', async () => {
    const { push } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'filling')]);
    expect(screen.getByTestId('applications-view').hidden).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
    push([row('j1', 'filling'), row('j2', 'queued')]);
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
  });

  it('switches back to Applications on the NEXT filling transition after switching away', async () => {
    const { push } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'filling')]);
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
    push([row('j1', 'submitted'), row('j2', 'filling')]);
    expect(screen.getByTestId('applications-view').hidden).toBe(false);
  });

  it('review arriving while on Chat shows in Applications when selected', async () => {
    const { push, review } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    push([row('j1', 'filling')]);
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    review(REVIEW);
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    expect(screen.getByText('Review before submit')).toBeTruthy();
  });
});
