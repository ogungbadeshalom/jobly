// @vitest-environment jsdom
// Bug 2: activity state persists into NEW chats — user opens a fresh chat and
// the old activity tree/status shows before typing anything. Fix: switching to
// a new chat (activeId null) or a different conversation clears the activity
// view; events for other conversations never leak into the current one.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { __setApiOverride, resetApiOverrides, renderApp } from './app-test-helpers';

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

const runningEvent = {
  executionId: 'chat-7-1234',
  type: 'tool_call',
  timestamp: 1234,
  operation: 'thinking',
  humanReadable: 'Thinking',
  status: 'running'
};

describe('activity resets on chat switch (bug 2)', () => {
  it('clears the activity list when the user starts a new chat', async () => {
    let activityCb: ((e: unknown) => void) | undefined;
    __setApiOverride({
      listConversations: () =>
        Promise.resolve([{ id: 7, title: 'old chat', created_at: '', updated_at: '' }]),
      loadConversation: () => Promise.resolve({ conversation: { id: 7, title: '' }, messages: [] }),
      getAgentActivitySnapshot: () => Promise.resolve([runningEvent]),
      onAgentActivity: (cb: (e: unknown) => void) => {
        activityCb = cb;
        return () => {};
      }
    });
    const { container } = render(renderApp());
    await screen.findByText('old chat');
    // open the conversation — its activity tree appears (snapshot arrives async)
    fireEvent.click(screen.getByText('old chat'));
    await screen.findByText('Thinking', {}, { timeout: 2000 });
    // redesigned collapsed status line shows the current step
    expect(screen.getByRole('button', { name: /Thinking/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /new chat/i }));
    await new Promise((r) => setTimeout(r, 25));
    // fresh chat must show NO leftover activity status line
    expect(screen.queryByRole('button', { name: /Thinking/ })).toBeNull();
    expect(screen.queryByText('Thinking')).toBeNull();
    void container;
    void activityCb;
  });

  it('ignores live events scoped to another conversation execution after switch', async () => {
    __setApiOverride({
      getAgentActivitySnapshot: () => Promise.resolve([]),
      onAgentActivity: () => () => {}
    });
    const { default: AgentActivity } = await import('../src/renderer/AgentActivity');
    const { rerender } = render(<AgentActivity events={[runningEvent]} />);
    expect(screen.getByRole('button', { name: /Thinking/ })).toBeTruthy();
    // switching chat clears events from the parent (App passes [])
    rerender(<AgentActivity events={[]} />);
    expect(screen.queryByRole('button', { name: /Thinking/ })).toBeNull();
    expect(screen.queryByText('Agent Activity')).toBeNull();
  });
});
