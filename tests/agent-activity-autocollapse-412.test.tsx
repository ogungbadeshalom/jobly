// @vitest-environment jsdom
// Issue #412: the chat turn's stage dropdown (AgentActivity status line +
// expandable stage list) must auto-collapse when the turn reaches its
// terminal "Done" state, so the transcript stays scannable. A manual expand
// AFTER completion must persist (no forced re-collapse); an in-progress turn
// must never have its expand state touched by the auto-collapse.
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import AgentActivity, { type ActivityEventView } from '../src/renderer/AgentActivity';

afterEach(() => cleanup());

const ev = (over: Partial<ActivityEventView>): ActivityEventView => ({
  executionId: 'chat-1',
  type: 'tool_call',
  timestamp: 1000,
  operation: 'understandMessage',
  humanReadable: 'Understanding your message',
  status: 'running',
  ...over
});

const runningEvents = () => [
  ev({ operation: 'understandMessage', humanReadable: 'Understanding your message', status: 'completed', timestamp: 1000, durationMs: 800 }),
  ev({ operation: 'thinking', humanReadable: 'Thinking', status: 'running', timestamp: 2000 })
];

const doneEvents = () => [
  ev({ operation: 'understandMessage', humanReadable: 'Understanding your message', status: 'completed', timestamp: 1000, durationMs: 800 }),
  ev({ operation: 'composingReply', humanReadable: 'Composing reply', status: 'completed', timestamp: 2000, durationMs: 3000 })
];

describe('AgentActivity auto-collapse on terminal transition (#412)', () => {
  it('collapses when the turn reaches Done (even if it was expanded mid-run)', () => {
    const { container, rerender } = render(<AgentActivity events={runningEvents()} running />);
    const toggle = screen.getByRole('button', { name: /Thinking/ });
    fireEvent.click(toggle); // user opens the stage list mid-run
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.activity-list')).not.toBeNull();

    rerender(<AgentActivity events={doneEvents()} running={false} />);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.activity-list')).toBeNull();
  });

  it('never auto-collapses an in-progress turn (state unchanged)', () => {
    const { rerender } = render(<AgentActivity events={runningEvents()} running />);
    const toggle = screen.getByRole('button', { name: /Thinking/ });
    fireEvent.click(toggle);
    // more steps stream in while still running — expand state untouched
    rerender(
      <AgentActivity
        events={[
          ...runningEvents().slice(0, 1),
          ev({ operation: 'composingReply', humanReadable: 'Composing reply', status: 'completed', timestamp: 2500, durationMs: 900 }),
          ev({ operation: 'submitApplication', humanReadable: 'Submitting the application', status: 'running', timestamp: 3000 })
        ]}
        running
      />
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Understanding your message')).toBeTruthy();
  });

  it('keeps a manually expanded COMPLETED turn expanded (no forced re-collapse)', () => {
    const { rerender } = render(<AgentActivity events={doneEvents()} running={false} />);
    const toggle = screen.getByRole('button', { name: /Done in 4s/ });
    fireEvent.click(toggle); // user re-opens the finished turn's stage list
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // a later prop refresh (rerender of the same terminal turn) must not close it
    rerender(<AgentActivity events={doneEvents()} running={false} />);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Understanding your message')).toBeTruthy();
  });
});
