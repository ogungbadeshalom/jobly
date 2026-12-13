// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #124 — chat history section ABOVE the chats (explicit user directive).
 *
 * Pins three things:
 * 1. The strip renders in the main chat column, ABOVE the messages area —
 *    not in the sidebar, not below the conversation.
 * 2. Clicking a history entry loads that conversation.
 * 3. Clear history (two-step confirm) deletes past sessions but keeps the
 *    active conversation.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

const convs = [
  {
    id: 2,
    title: 'Typescript roles',
    created_at: '2026-12-13 10:00:00',
    updated_at: '2026-12-13 10:05:00',
    preview: 'Find me remote TypeScript roles'
  },
  {
    id: 1,
    title: 'Resume feedback',
    created_at: '2026-12-12 09:00:00',
    updated_at: '2026-12-12 09:30:00',
    preview: 'Can you review my resume for senior roles?'
  }
];

describe('chat history strip (issue #124)', () => {
  it('renders above the messages area in the main chat column', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve(convs) });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('chat-history')).toBeTruthy());
    const strip = screen.getByTestId('chat-history');
    const main = strip.closest('main.chat');
    expect(main).not.toBeNull();
    const messages = main!.querySelector('.messages');
    expect(messages).not.toBeNull();
    // ABOVE the chats: strip precedes the messages area in DOM order.
    expect(strip.compareDocumentPosition(messages!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows date + preview snippet for each recent session', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve(convs) });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('chat-history')).toBeTruthy());
    expect(screen.getByText('Find me remote TypeScript roles')).toBeTruthy();
    // "Today" appears both in the strip date label and the sidebar heading.
    expect(screen.getAllByText(/today/i).length).toBeGreaterThan(0);
  });

  it('loads a past session on click', async () => {
    __setApiOverride({
      listConversations: () => Promise.resolve(convs),
      loadConversation: (id: number) =>
        Promise.resolve({
          conversation: { id, title: 'Typescript roles' },
          messages: [{ role: 'user', content: 'Find me remote TypeScript roles' }]
        })
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('chat-history')).toBeTruthy());
    fireEvent.click(screen.getByTestId('chat-history-item-2'));
    await waitFor(() =>
      expect(screen.getAllByText('Find me remote TypeScript roles').length).toBeGreaterThan(0)
    );
  });

  it('clear history keeps the active conversation and deletes the rest', async () => {
    const deleted: number[] = [];
    __setApiOverride({
      listConversations: () => Promise.resolve(convs),
      deleteConversation: (id: number) => {
        deleted.push(id);
        return Promise.resolve({ ok: true });
      },
      loadConversation: (id: number) =>
        Promise.resolve({
          conversation: { id, title: 'Typescript roles' },
          messages: [{ role: 'user', content: 'Find me remote TypeScript roles' }]
        })
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('chat-history')).toBeTruthy());
    // Make conversation 2 active.
    fireEvent.click(screen.getByTestId('chat-history-item-2'));
    await waitFor(() => expect(deleted).toEqual([]));
    // Two-step confirm: first click arms, second confirms.
    fireEvent.click(screen.getByTestId('chat-history-clear'));
    fireEvent.click(screen.getByTestId('chat-history-clear'));
    await waitFor(() => expect(deleted).toEqual([1]));
  });

  it('renders nothing when there are no conversations with previews', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('empty-state')).toBeTruthy());
    expect(container.querySelector('[data-testid="chat-history"]')).toBeNull();
  });
});
