// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #147 — the sidebar History section (PR #143 / #135) is removed.
 * Required behaviour:
 * 1. No History section anywhere in the sidebar (UI only — ChatStore
 *    persistence layer stays untouched).
 * 2. A "Chats" heading sits above the chats list, matching the sidebar's
 *    section-heading style.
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

describe('sidebar history removal + Chats header (issue #147)', () => {
  it('does not render the History section in the sidebar', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve(convs) });
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getAllByText('Typescript roles').length).toBeGreaterThan(0));
    expect(container.querySelector('[data-testid="chat-history"]')).toBeNull();
    expect(container.querySelector('[data-testid^="chat-history-item-"]')).toBeNull();
    expect(container.querySelector('[data-testid="chat-history-clear"]')).toBeNull();
    expect(screen.queryByText('History')).toBeNull();
  });

  it('renders a "Chats" heading above the chats list', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve(convs) });
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getAllByText('Typescript roles').length).toBeGreaterThan(0));
    const heading = screen.getByText('Chats');
    expect(heading.closest('aside.sidebar')).not.toBeNull();
    // Same section-heading style as the date-bucket group headings.
    expect(heading.className).toContain('conv-group-heading');
    // Above the chats: heading precedes the conversation items in DOM order.
    const firstItem = container.querySelector('.conv-item')!;
    expect(firstItem).not.toBeNull();
    expect(
      heading.compareDocumentPosition(firstItem) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
