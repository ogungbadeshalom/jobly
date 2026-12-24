// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import AgentActivity, { type ActivityEventView } from '../src/renderer/AgentActivity';

afterEach(() => cleanup());

const ev = (over: Partial<ActivityEventView>): ActivityEventView => ({
  executionId: 'job-1',
  type: 'tool_call',
  timestamp: 1000,
  operation: 'extractFormFields',
  humanReadable: 'Reading the application form',
  status: 'running',
  ...over
});

const runningEvents = () => [
  ev({ operation: 'mapForm', humanReadable: 'Planning your answers', status: 'completed', timestamp: 1000, durationMs: 2000 }),
  ev({ operation: 'fillFields', humanReadable: 'Filling in the application form', status: 'running', timestamp: 3000 })
];

const doneEvents = () => [
  ev({ operation: 'mapForm', humanReadable: 'Planning your answers', status: 'completed', timestamp: 1000, durationMs: 2000 }),
  ev({ operation: 'fillFields', humanReadable: 'Filling in the application form', status: 'completed', timestamp: 3000, durationMs: 10_000 })
];

const failedEvents = () => [
  ev({ operation: 'mapForm', humanReadable: 'Planning your answers', status: 'completed', timestamp: 1000, durationMs: 2000 }),
  ev({
    type: 'tool_failed',
    operation: 'fillFields',
    humanReadable: 'Filling in the application form',
    status: 'failed',
    timestamp: 3000,
    durationMs: 5000,
    detail: 'the form did not load'
  })
];

describe('AgentActivity (collapsed single-line redesign)', () => {
  it('renders nothing when there are no events', () => {
    const { container } = render(<AgentActivity events={[]} />);
    expect(container.firstChild).toBeNull();
  });

  describe('running state', () => {
    it('shows ONLY the current step in plain words with a pulsing dot, collapsed by default', () => {
      const { container } = render(<AgentActivity events={runningEvents()} running />);
      const toggle = screen.getByRole('button', { name: /Filling in the application form/ });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      // pulsing dot marker present
      expect(toggle.querySelector('.activity-status-dot-running')).toBeTruthy();
      // current step = the latest running event, not past steps
      expect(toggle.textContent).not.toContain('Planning your answers');
      // no step counts, no history visible
      expect(toggle.textContent).not.toMatch(/step/);
      expect(container.querySelector('.activity-list')).toBeNull();
    });

    it('falls back to the latest event text when no event is running', () => {
      render(
        <AgentActivity events={[ev({ humanReadable: 'Reading the application form', status: 'pending' })]} />
      );
      expect(screen.getByRole('button', { name: /Reading the application form/ })).toBeTruthy();
    });
  });

  describe('completed state', () => {
    it('shows a small muted "Done in <duration>" line with a checkmark, collapsed', () => {
      const { container } = render(<AgentActivity events={doneEvents()} running={false} />);
      const toggle = screen.getByRole('button', { name: /Done in 12s/ });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.querySelector('.activity-status-dot-done')).toBeTruthy();
      expect(container.querySelector('.activity-list')).toBeNull();
      // no history visible until expanded
      expect(screen.queryByText('Filling in the application form')).toBeNull();
    });
  });

  describe('failed state', () => {
    it('shows "Failed: <reason>" with an error indicator, collapsed', () => {
      const { container } = render(<AgentActivity events={failedEvents()} running={false} />);
      const toggle = screen.getByRole('button', { name: /Failed: the form did not load/ });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.querySelector('.activity-status-dot-failed')).toBeTruthy();
      expect(container.querySelector('.activity-list')).toBeNull();
    });
  });

  describe('click toggle (both states)', () => {
    it('running: click expands the full detail tree, click again collapses back to the line', () => {
      const { container } = render(<AgentActivity events={runningEvents()} running />);
      const toggle = screen.getByRole('button', { name: /Filling in the application form/ });

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      // full tree: past steps + nested ops + durations
      expect(container.querySelector('.activity-list')).not.toBeNull();
      expect(screen.getByText('Planning your answers')).toBeTruthy();
      expect(screen.getAllByText('Filling in the application form').length).toBeGreaterThan(0);
      expect(screen.getByText('2.0s')).toBeTruthy();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('.activity-list')).toBeNull();
    });

    it('completed: click expands the full detail tree, click again collapses back to the Done line', () => {
      render(<AgentActivity events={doneEvents()} running={false} />);
      const toggle = screen.getByRole('button', { name: /Done in 12s/ });

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByText('Filling in the application form')).toBeTruthy();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText('Filling in the application form')).toBeNull();
    });

    it('failed: click expands the tree (error detail visible), click again collapses', () => {
      render(<AgentActivity events={failedEvents()} running={false} />);
      const toggle = screen.getByRole('button', { name: /Failed: the form did not load/ });

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByText('the form did not load')).toBeTruthy();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });

    it('nothing auto-expands during the run unless the user clicks', () => {
      const { rerender } = render(<AgentActivity events={runningEvents()} running />);
      const toggle = screen.getByRole('button', { name: /Filling in the application form/ });
      // step changes over time — still collapsed, no history
      rerender(
        <AgentActivity
          events={[
            ...runningEvents().slice(0, 1),
            ev({ operation: 'fillFields', humanReadable: 'Filling in the application form', status: 'completed', timestamp: 3000, durationMs: 4000 }),
            ev({ operation: 'submitApplication', humanReadable: 'Submitting the application', status: 'running', timestamp: 7000 })
          ]}
          running
        />
      );
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.textContent).toContain('Submitting the application');
    });

    it('expansion persists across step changes while the run is in progress (issue #412: it auto-collapses only at the terminal transition)', () => {
      const { rerender } = render(<AgentActivity events={runningEvents()} running />);
      const toggle = screen.getByRole('button', { name: /Filling in the application form/ });
      fireEvent.click(toggle);
      rerender(
        <AgentActivity
          events={[
            ...runningEvents().slice(0, 1),
            ev({ operation: 'submitApplication', humanReadable: 'Submitting the application', status: 'running', timestamp: 7000 })
          ]}
          running
        />
      );
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getAllByText('Submitting the application').length).toBeGreaterThan(0);
    });
  });

  it('trims very long event lists in the expanded tree to keep the UI responsive', () => {
    const many: ActivityEventView[] = [];
    for (let i = 0; i < 400; i++) {
      many.push(ev({ operation: `op_${i}`, humanReadable: `Step ${i}`, status: 'completed', timestamp: i + 1 }));
    }
    const { container } = render(<AgentActivity events={many} running={false} />);
    fireEvent.click(screen.getByRole('button'));
    const rows = container.querySelectorAll('.activity-row');
    expect(rows.length).toBeLessThanOrEqual(120);
    expect(container.textContent).toContain('Step 399');
  });

  describe('per-turn status lifecycle (issue #411)', () => {
    // Turn N: the chat pipeline emitted a composingReply row that failed
    // (gateway error). Turn N+1: a successful deterministic pipeline turn in a
    // NEW executionId (each turn gets `chat-<conversationId>-<ts>`).
    const failedTurnN = () => [
      ev({
        executionId: 'chat-conv-1-1000',
        operation: 'composingReply',
        humanReadable: 'Composing reply',
        status: 'failed',
        timestamp: 1000,
        durationMs: 300,
        detail: 'AI gateway unreachable'
      })
    ];
    const successfulTurnN1 = () => [
      ev({
        executionId: 'chat-conv-1-5000',
        operation: 'understandMessage',
        humanReadable: 'Understanding your message',
        status: 'completed',
        timestamp: 5000,
        durationMs: 50
      }),
      ev({
        executionId: 'chat-conv-1-5000',
        operation: 'composingReply',
        humanReadable: 'Composing reply',
        status: 'completed',
        timestamp: 5100,
        durationMs: 900
      })
    ];

    it('turn N with a gateway error is labeled Failed while it is the latest turn', () => {
      render(<AgentActivity events={failedTurnN()} running={false} />);
      const toggle = screen.getByRole('button', { name: /Failed: AI gateway unreachable/ });
      expect(toggle.querySelector('.activity-status-dot-failed')).toBeTruthy();
    });

    it('a successful pipeline turn N+1 shows Done, not Failed, despite the earlier failed turn', () => {
      const { rerender } = render(<AgentActivity events={failedTurnN()} running={false} />);
      rerender(<AgentActivity events={[...failedTurnN(), ...successfulTurnN1()]} running={false} />);
      const toggle = screen.getByRole('button', { name: /Done in / });
      expect(toggle.textContent).not.toContain('Failed');
      expect(toggle.querySelector('.activity-status-dot-failed')).toBeNull();
      expect(toggle.querySelector('.activity-status-dot-done')).toBeTruthy();
    });

    it('the failed turn N+2 LLM status stays independent: a later running turn shows its step, not the old failure', () => {
      const { rerender } = render(
        <AgentActivity events={[...failedTurnN(), ...successfulTurnN1()]} running={false} />
      );
      // turn N+2 starts streaming in another new executionId
      rerender(
        <AgentActivity
          events={[
            ...failedTurnN(),
            ...successfulTurnN1(),
            ev({
              executionId: 'chat-conv-1-9000',
              operation: 'composingReply',
              humanReadable: 'Composing reply',
              status: 'running',
              timestamp: 9000
            })
          ]}
          running
        />
      );
      const toggle = screen.getByRole('button', { name: /Composing reply/ });
      expect(toggle.textContent).not.toContain('Failed');
      expect(toggle.querySelector('.activity-status-dot-running')).toBeTruthy();
    });

    it('the expanded detail tree still shows history, including the old failed row', () => {
      const { rerender } = render(<AgentActivity events={failedTurnN()} running={false} />);
      rerender(<AgentActivity events={[...failedTurnN(), ...successfulTurnN1()]} running={false} />);
      fireEvent.click(screen.getByRole('button', { name: /Done in / }));
      expect(screen.getByText('AI gateway unreachable')).toBeTruthy();
      expect(screen.getByText('Understanding your message')).toBeTruthy();
    });
  });

  it('indents nested events under their parent in the expanded tree', () => {
    const events = [
      ev({ status: 'completed', durationMs: 1000 }),
      ev({
        executionId: 'sub-1',
        type: 'sub_started',
        operation: 'launchOverCdp',
        humanReadable: 'Starting your browser',
        status: 'completed',
        parentExecutionId: 'job-1'
      })
    ];
    const { container } = render(<AgentActivity events={events} running={false} />);
    fireEvent.click(screen.getByRole('button'));
    const nested = screen.getByText('Starting your browser').closest('.activity-row');
    expect(nested?.className).toContain('activity-row-nested');
  });
});
