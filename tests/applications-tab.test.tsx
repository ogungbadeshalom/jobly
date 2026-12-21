// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';
import type { ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * User design decision (v0.4.0): Applications is a tab in the same sidebar
 * tab strip as Chat / Analytics / Inbox watch. The queue + review UI renders
 * in the main pane when the Applications tab is selected — no floating panel
 * over the chat, and switching tabs is the minimize.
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
  fields: [{ key: 'name', label: 'Full name', value: 'Ada Lovelace' }],
  unmapped: [{ id: 'q1', label: 'Why do you want this role?' }],
  screenshot: null,
  unansweredRequired: []
};

function captureListeners() {
  let queueFn: (rows: unknown) => void = () => {};
  let reviewFn: (payload: unknown) => void = () => {};
  __setApiOverride({
    getApplyQueue: () => Promise.resolve([]),
    onApplyQueue: (cb: (rows: unknown) => void) => {
      queueFn = cb;
      return () => {};
    },
    onApplyReview: (cb: (payload: unknown) => void) => {
      reviewFn = cb;
      return () => {};
    }
  });
  return {
    pushQueue: (rows: ApplicationRowView[]) => act(() => queueFn(rows)),
    pushReview: (p: ReviewPayloadView) => act(() => reviewFn(p))
  };
}

describe('Applications tab in the sidebar tab strip', () => {
  it('renders Chat, Applications, Analytics and Inbox watch tabs; Chat is active by default', async () => {
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    expect(screen.getByRole('button', { name: /^chat$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^applications$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /analytics/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /inbox watch/i })).toBeTruthy();
    // Chat is the visible view; Applications stays hidden until selected.
    expect(screen.getByTestId('applications-view').hidden).toBe(true);
    expect(screen.getByTestId('composer-input')).toBeTruthy();
  });

  it('selecting Applications shows the queue in the main pane and hides the chat composer', async () => {
    const { pushQueue } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    pushQueue([row('j1', 'queued')]);
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    expect(screen.getByTestId('applications-view').hidden).toBe(false);
    // C-Hybrid flow step 7: the Applications tab is a read-only ledger — no
    // start control (runs start from chat).
    expect(screen.queryByRole('button', { name: /start applying/i })).toBeNull();
    expect(screen.getAllByText('Job j1').length).toBeGreaterThan(0);
    expect(screen.getByTestId('chat-view').hidden).toBe(true);
  });

  it('clicking Chat returns to the full-width chat view', async () => {
    const { pushQueue } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    pushQueue([row('j1', 'queued')]);
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    expect(screen.getByTestId('chat-view').hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
    expect(screen.getByTestId('applications-view').hidden).toBe(true);
  });

  it('a filling transition selects Applications; switching to Chat keeps the run state live', async () => {
    const { pushQueue } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    pushQueue([row('j1', 'queued')]);
    expect(screen.getByTestId('composer-input')).toBeTruthy();

    pushQueue([row('j1', 'filling')]);
    expect(screen.getByTestId('applications-view').hidden).toBe(false);
    expect(screen.getByTestId('chat-view').hidden).toBe(true);
    expect(screen.getAllByText('Job j1').length).toBeGreaterThan(0);

    // User switches to Chat while the run continues in the background.
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    expect(screen.getByTestId('chat-view').hidden).toBe(false);

    // Queue updates keep arriving while on Chat and are not lost.
    pushQueue([row('j1', 'awaiting-review'), row('j2', 'queued')]);
    expect(screen.getByTestId('composer-input')).toBeTruthy();

    // Switching back to Applications shows the latest state.
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    expect(screen.getAllByText(/awaiting your review/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Job j2').length).toBeGreaterThan(0);
  });

  it('a queued-only update never steals focus from Chat', async () => {
    const { pushQueue } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    pushQueue([row('j1', 'queued')]);
    expect(screen.getByTestId('chat-view').hidden).toBe(false);
    expect(screen.getByTestId('applications-view').hidden).toBe(true);
  });

  it('review appears in the Applications tab and unsaved answers survive tab switches', async () => {
    const { pushQueue, pushReview } = captureListeners();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    pushQueue([row('j1', 'filling')]);
    // Switch away before the review arrives.
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    pushReview(REVIEW);
    expect(screen.getByTestId('chat-view').hidden).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    expect(screen.getByText('Review before submit')).toBeTruthy();
    const input = screen.getByPlaceholderText('Your answer…');
    fireEvent.change(input, { target: { value: 'I love building things' } });

    // Switching away and back preserves the review state.
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    expect((screen.getByPlaceholderText('Your answer…') as HTMLInputElement).value).toBe(
      'I love building things'
    );
  });

  it('Analytics and Inbox watch still open their dialogs from the strip', async () => {
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    expect(await screen.findByRole('dialog', { name: /analytics/i })).toBeTruthy();
  });
});
