import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * Issue #155 — queue UI: fit% chip per row + pin/unpin override.
 */

afterEach(() => cleanup());

const row = (over: Partial<ApplicationRowView>): ApplicationRowView => ({
  job_id: 'j1',
  title: 'Frontend Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1',
  source: 'greenhouse',
  state: 'queued',
  error: '',
  ...over
});

const base = {
  queue: [row({})],
  review: null,
  onStart: () => {},
  onSubmit: () => {},
  onRetry: () => {},
  onLearn: () => {}
} as unknown as Parameters<typeof ApplyPanel>[0];

describe('fit% chip (issue #155 #4)', () => {
  it('shows the fit% on scored rows', () => {
    render(<ApplyPanel {...base} queue={[row({ fit_percent: 87 })]} />);
    expect(screen.getByText('87%')).toBeDefined();
  });

  it('shows nothing for unscored rows (no fake 0%)', () => {
    render(<ApplyPanel {...base} queue={[row({ fit_percent: null })]} />);
    expect(screen.queryByText(/%/)).toBeNull();
  });
});

describe('pin override (issue #155 #4)', () => {
  it('renders Pin on queued rows and calls onTogglePinned(jobId, true)', () => {
    const onTogglePinned = vi.fn();
    render(<ApplyPanel {...base} onTogglePinned={onTogglePinned} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
    expect(onTogglePinned).toHaveBeenCalledWith('j1', true);
  });

  it('a pinned row shows Unpin and toggles back', () => {
    const onTogglePinned = vi.fn();
    render(
      <ApplyPanel {...base} queue={[row({ pinned: 1 })]} onTogglePinned={onTogglePinned} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    expect(onTogglePinned).toHaveBeenCalledWith('j1', false);
  });

  it('no pin button without the handler (backward compat)', () => {
    render(<ApplyPanel {...base} />);
    expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull();
  });

  it('terminal rows never show pin controls', () => {
    render(
      <ApplyPanel
        {...base}
        queue={[row({ state: 'submitted' })]}
        onTogglePinned={() => {}}
      />
    );
    expect(screen.queryByRole('button', { name: /pin/i })).toBeNull();
  });
});
