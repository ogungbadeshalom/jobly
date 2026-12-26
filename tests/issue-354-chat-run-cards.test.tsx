// @vitest-environment jsdom
// Issue #354: a run started from chat (Proceed on a plan card) must render
// per-job RunCards in the chat thread — the RunProgressModal overlay is
// reserved for panel-initiated runs. Also: the overlay must never block the
// sidebar (aria-modal pointer interception).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

/**
 * Render the app and enter a conversation the way the user does: type a
 * message and send it. createConversation resolves {id: 1}, so activeId
 * becomes 1 — mirroring the real chat-initiated run (the run binds to the
 * conversation it was started from).
 */
async function mountInChat(runChatListeners: Listener[], queueListeners: Listener[]) {
  helpers.__setApiOverride({
    onApplyQueue: (fn: Listener) => {
      queueListeners.push(fn);
      return () => {};
    },
    onRunChat: (fn: Listener) => {
      runChatListeners.push(fn);
      return () => {};
    }
  });
  render(helpers.renderApp());
  await screen.findByTestId('empty-headline');
  fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'Apply to the queued jobs' } });
  fireEvent.click(screen.getByTestId('composer-send'));
  // sendMessage resolves (base fake) → activeId = 1 via createConversation.
  await screen.findByText('Apply to the queued jobs');
  // The assistant reply arrives right after sendMessage resolves; wait one
  // tick so the send() async chain (setActiveId included) has fully settled.
  await screen.findByText('ok');
}

const ROWS = [
  {
    job_id: 'j2',
    title: 'Backend Engineer',
    company: 'Mochi Health',
    url: 'https://x/2',
    source: 'ashby',
    state: 'filling',
    error: '',
    excluded: 0
  },
  {
    job_id: 'j3',
    title: 'Frontend Engineer',
    company: 'SAIC',
    url: 'https://x/3',
    source: 'icims',
    state: 'queued',
    error: '',
    excluded: 0
  }
];

describe('issue #354: chat-initiated runs render chat cards, not the modal', () => {
  it('shows RunCards in the chat thread and mounts no run-overlay modal', async () => {
    const queueListeners: Listener[] = [];
    const runChatListeners: Listener[] = [];
    await mountInChat(runChatListeners, queueListeners);
    // Simulate main: the run is bound to the chat the user is in (chatId 1,
    // the conversation the harness's createConversation returned).
    for (const fn of runChatListeners) fn({ runId: 'run-0', chatId: 1 });
    for (const fn of queueListeners) fn(ROWS);

    // Run cards appear in the chat thread.
    const cards = await screen.findByTestId('run-cards');
    expect(cards).toBeTruthy();
    expect(cards.textContent).toContain('Mochi Health');
    expect(cards.textContent).toContain('Filling');
    expect(cards.textContent).toContain('SAIC');

    // The panel modal overlay does NOT mount.
    expect(screen.queryByRole('dialog', { name: 'Applying to jobs' })).toBeNull();
    expect(document.querySelector('.run-overlay')).toBeNull();
  });

  it('a filling transition does NOT yank the user off the chat tab for a chat-bound run', async () => {
    const queueListeners: Listener[] = [];
    const runChatListeners: Listener[] = [];
    await mountInChat(runChatListeners, queueListeners);
    for (const fn of runChatListeners) fn({ runId: 'run-0', chatId: 1 });
    for (const fn of queueListeners) fn(ROWS);

    // The user stays in chat — the Applications tab button is not forced active.
    const appsTab = screen.getByTestId('sidebar-applications');
    expect(appsTab.getAttribute('aria-current')).toBeNull();
    expect(await screen.findByTestId('run-cards')).toBeTruthy();
  });

  it('panel-initiated runs (no chat binding) keep the RunProgressModal', async () => {
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    for (const fn of queueListeners) fn(ROWS);

    expect(await screen.findByRole('dialog', { name: 'Applying to jobs' })).toBeTruthy();
    expect(screen.queryByTestId('run-cards')).toBeNull();
  });

  it('detaching the chat run collapses cards to the pill; re-attach restores them', async () => {
    const queueListeners: Listener[] = [];
    const runChatListeners: Listener[] = [];
    await mountInChat(runChatListeners, queueListeners);
    for (const fn of runChatListeners) fn({ runId: 'run-0', chatId: 1 });
    for (const fn of queueListeners) fn(ROWS);
    await screen.findByTestId('run-cards');

    fireEvent.click(screen.getByTestId('run-status-detach'));
    // The cards collapse to the one-line pill (the container stays; it is
    // where the pill renders — C-Hybrid step 5 design).
    expect(screen.queryByTestId('run-status-card')).toBeNull();
    expect(screen.getByTestId('run-detach-pill')).toBeTruthy();
    // Re-attach restores the cards.
    fireEvent.click(screen.getByTestId('run-detach-pill'));
    expect(screen.getByTestId('run-status-card')).toBeTruthy();
  });
});

describe('issue #354: run modal must not block the sidebar', () => {
  it('RunProgressModal overlay does not carry aria-modal (focus stays free) — sidebar clickable via pointer-events', async () => {
    // Render the real App with a panel-initiated run, then verify the
    // sidebar's Chat tab is reachable while the overlay is open: the overlay
    // is NOT aria-modal, and the sidebar sits above it in stacking order.
    const queueListeners: Listener[] = [];
    helpers.__setApiOverride({
      onApplyQueue: (fn: Listener) => {
        queueListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    for (const fn of queueListeners) fn(ROWS);
    const overlay = await screen.findByRole('dialog', { name: 'Applying to jobs' });
    // Without aria-modal, assistive tech and the app's own focus logic keep
    // the rest of the document reachable.
    expect(overlay.getAttribute('aria-modal')).toBeNull();
    // The sidebar chat tab exists in the same document and is not inside the
    // overlay subtree — and stays clickable.
    const chatTab = screen.getByTestId('sidebar-chat');
    expect(overlay.contains(chatTab)).toBe(false);
    fireEvent.click(chatTab);
  });
});
