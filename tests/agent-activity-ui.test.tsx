// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from '@testing-library/react';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { fireEvent } from '@testing-library/react';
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

describe('AgentActivity', () => {
  it('renders nothing when there are no events', () => {
    const { container } = render(<AgentActivity events={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('fix 4: a completion/failed rebroadcast REPLACES its running row — no orphaned spinner', () => {
    // Main-process tracker mutates the paired row in place and re-emits it;
    // the renderer must upsert (same executionId+operation+timestamp) instead
    // of appending, or the original running row keeps its animated dot forever.
    render(
      <AgentActivity
        events={[
          ev({ type: 'tool_call', status: 'running' }),
          ev({ type: 'tool_failed', status: 'failed', timestamp: 1000, durationMs: 10_700, detail: 'gateway unreachable' })
        ]}
      />
    );
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('aria-label')).toMatch(/failed/);
    expect(screen.queryByLabelText(/running/)).toBeNull();
  });

  it('renders a collapsible block titled Agent Activity', () => {
    render(<AgentActivity events={[ev({})]} />);
    expect(screen.getByText('Agent Activity')).toBeTruthy();
  });

  it('shows the human-readable line for each event', () => {
    render(
      <AgentActivity
        events={[ev({}), ev({ operation: 'fillFields', humanReadable: 'Filling in your details' })]}
      />
    );
    expect(screen.getByText('Reading the application form')).toBeTruthy();
    expect(screen.getByText('Filling in your details')).toBeTruthy();
  });

  it('marks running operations with an aria status, completed with a checkmark', () => {
    render(
      <AgentActivity
        events={[
          ev({ status: 'running' }),
          ev({ operation: 'fillFields', humanReadable: 'Filling in your details', status: 'completed' })
        ]}
      />
    );
    expect(screen.getByLabelText(/Reading the application form.*running/)).toBeTruthy();
    expect(screen.getByLabelText(/Filling in your details.*completed/)).toBeTruthy();
  });

  it('shows the failed status and a sanitized error detail', () => {
    render(
      <AgentActivity
        events={[
          ev({
            type: 'tool_failed',
            status: 'failed',
            operation: 'navigate',
            humanReadable: 'Opening the application page',
            detail: 'navigation timed out after 60s'
          })
        ]}
      />
    );
    expect(screen.getByText(/navigation timed out after 60s/)).toBeTruthy();
    expect(screen.getByLabelText(/Opening the application page.*failed/)).toBeTruthy();
  });

  it('shows per-operation duration for completed events', () => {
    render(<AgentActivity events={[ev({ status: 'completed', durationMs: 2500 })]} />);
    expect(screen.getByText('2.5s')).toBeTruthy();
  });

  it('indents nested events under their parent (tree connectors)', () => {
    render(
      <AgentActivity
        events={[ev({}), ev({ executionId: 'sub-1', type: 'sub_started', operation: 'launchOverCdp', humanReadable: 'Starting your browser', status: 'completed', parentExecutionId: 'job-1' })]}
      />
    );
    const nested = screen.getByText('Starting your browser').closest('.activity-row');
    expect(nested?.className).toContain('activity-row-nested');
  });

  it('auto-follows: block stays expanded by default while running', () => {
    render(<AgentActivity events={[ev({})]} autoFollow />);
    const toggle = screen.getByRole('button', { name: /Agent Activity/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('can collapse and re-expand', () => {
    render(<AgentActivity events={[ev({})]} />);
    const toggle = screen.getByRole('button', { name: /Agent Activity/ });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('trims very long event lists to keep the UI responsive', () => {
    const many: ActivityEventView[] = [];
    for (let i = 0; i < 400; i++) {
      many.push(ev({ operation: `op_${i}`, humanReadable: `Step ${i}`, status: 'completed', timestamp: i + 1 }));
    }
    const { container } = render(<AgentActivity events={many} />);
    const rows = container.querySelectorAll('.activity-row');
    expect(rows.length).toBeLessThanOrEqual(120);
    // latest events preserved
    expect(container.textContent).toContain('Step 399');
  });

  it('renders pending events muted', () => {
    render(<AgentActivity events={[ev({ status: 'pending' })]} />);
    expect(screen.getByLabelText(/Reading the application form.*pending/)).toBeTruthy();
  });

  describe('auto-minimize (round 4)', () => {
    const doneEvents = () => [
      ev({ status: 'completed', durationMs: 2500 }),
      ev({ operation: 'fillFields', humanReadable: 'Filling in your details', status: 'completed', durationMs: 9000 })
    ];

    it('(a) stays expanded while the execution is running', () => {
      render(<AgentActivity events={[ev({ status: 'running' })]} running />);
      const toggle = screen.getByRole('button', { name: /Agent Activity/ });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });

    it('(b) auto-collapses after terminal state + reply rendered, after a delay', () => {
      vi.useFakeTimers();
      try {
        const { rerender } = render(<AgentActivity events={doneEvents()} running />);
        const toggle = screen.getByRole('button', { name: /Agent Activity/ });
        expect(toggle.getAttribute('aria-expanded')).toBe('true');

        // execution completed AND reply rendered
        rerender(<AgentActivity events={doneEvents()} running={false} />);
        expect(toggle.getAttribute('aria-expanded')).toBe('true'); // before the delay elapses
        act(() => {
          vi.advanceTimersByTime(2000);
        });
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
      } finally {
        vi.useRealTimers();
      }
    });

    it('(c) does not override a manual expand during that execution', () => {
      vi.useFakeTimers();
      try {
        const { rerender } = render(<AgentActivity events={doneEvents()} running />);
        const toggle = screen.getByRole('button', { name: /Agent Activity/ });
        // user collapses then re-expands manually while running
        fireEvent.click(toggle);
        fireEvent.click(toggle);
        rerender(<AgentActivity events={doneEvents()} running={false} />);
        act(() => {
          vi.advanceTimersByTime(2000);
        });
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
      } finally {
        vi.useRealTimers();
      }
    });

    it('(d) failed executions stay expanded (error must remain visible)', () => {
      vi.useFakeTimers();
      try {
        const failed = [ev({ type: 'tool_failed', status: 'failed', detail: 'gateway unreachable' })];
        const { rerender } = render(<AgentActivity events={failed} running />);
        rerender(<AgentActivity events={failed} running={false} />);
        act(() => {
          vi.advanceTimersByTime(2000);
        });
        const toggle = screen.getByRole('button', { name: /Agent Activity/ });
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
      } finally {
        vi.useRealTimers();
      }
    });

    it('(e) collapsed header shows step count and total duration', () => {
      render(<AgentActivity events={doneEvents()} running={false} />);
      const toggle = screen.getByRole('button', { name: /Agent Activity/ });
      fireEvent.click(toggle); // collapse
      expect(toggle.textContent).toMatch(/2 steps/);
      expect(toggle.textContent).toMatch(/11\.5s/); // 2.5 + 9.0
    });

    it('(f) clicking the collapsed row re-expands the full tree', () => {
      vi.useFakeTimers();
      try {
        const { rerender } = render(<AgentActivity events={doneEvents()} running />);
        rerender(<AgentActivity events={doneEvents()} running={false} />);
        act(() => {
          vi.advanceTimersByTime(2000);
        });
        const toggle = screen.getByRole('button', { name: /Agent Activity/ });
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(screen.getByText('Reading the application form')).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
