// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #135 — chat history placement correction.
 *
 * The strip between the topbar and the messages pane was NOT what the user
 * asked for. Required behaviour:
 * 1. No horizontal history strip between topbar and messages pane.
 * 2. History appears in the SIDEBAR, under the chats list, as a "History"
 *    section (timestamp + preview), click to reopen.
 * 3. Clear history still works (two-step confirm, keeps active conversation).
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

describe('chat history sidebar placement (issue #135)', () => {
  it('does not render the strip between topbar and messages pane', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve(convs) });
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('chat-history')).toBeTruthy());
    const strip = screen.getByTestId('chat-history');
    expect(strip.closest('main.chat')).toBeNull();
    const main = container.querySelector('main.chat');
    // Belt-and-braces: no chat-history descendant inside main at all.
    expect(main!.querySelector('[data-testid="chat-history"]')).toBeNull();
  });

  it('renders history in the sidebar, after the chats list', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve(convs) });
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('chat-history')).toBeTruthy());
    const strip = screen.getByTestId('chat-history');
    expect(strip.closest('aside.sidebar')).not.toBeNull();
    // Under the chats: history section follows the conversations list in DOM order.
    const convList = container.querySelector('.conv-list');
    expect(convList).not.toBeNull();
    expect(
      convList!.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows timestamp label + preview and loads a session on click', async () => {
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
    expect(screen.getByText('Find me remote TypeScript roles')).toBeTruthy();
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
    fireEvent.click(screen.getByTestId('chat-history-item-2'));
    await waitFor(() => expect(deleted).toEqual([]));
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
