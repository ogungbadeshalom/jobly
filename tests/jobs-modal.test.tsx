// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ApplicationRowView } from '../src/renderer/ApplyPanel';
import { JobsModal, Job } from '../src/renderer/JobsModal';

const JOBS: Job[] = [
  {
    id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    location: 'Remote',
    url: 'https://x/j1',
    source: 'greenhouse',
    description: 'TypeScript services.',
    fit: { score: 80, matchedKeywords: ['typescript', 'node.js'], reasons: ['2 resume keywords found'] }
  },
  {
    id: 'j2',
    title: 'Barista',
    company: 'Coffee Co',
    location: 'Lagos',
    url: 'https://x/j2',
    source: 'lever',
    description: 'Coffee.',
    fit: { score: 5, matchedKeywords: [], reasons: [] }
  }
];

// Minimal happy-dom/jsdom setup: use @testing-library/react.
// jsdom env must be available via vitest's environment; we declare it above.

describe('JobsModal', () => {
  afterEach(() => cleanup());

  const setup = (props: Record<string, unknown> = {}) =>
    render(
      <JobsModal
        open={true}
        jobs={JOBS}
        busy={false}
        onClose={() => {}}
        queue={(props.queue as ApplicationRowView[] | undefined) ?? []}
        {...props}
      />
    );

  it('renders nothing when closed', () => {
    const { container } = render(<JobsModal open={false} jobs={JOBS} busy={false} onClose={() => {}} queue={[]} />);
    expect(container.textContent).toBe('');
  });

  it('lists jobs with title, company, location, source and score', () => {
    setup();
    expect(screen.getByText('Senior Software Engineer')).toBeTruthy();
    expect(screen.getByText(/Acme · Remote · greenhouse/)).toBeTruthy();
    // Issue #273: score chip is "NN% match · <positive label>".
    expect(screen.getByText(/80% match · Strong match/i)).toBeTruthy();
  });

  it('shows the "why it fits" strip with matched keywords', () => {
    setup();
    expect(screen.getByText('Why it fits:')).toBeTruthy();
    expect(screen.getByText('typescript')).toBeTruthy();
    expect(screen.getByText('node.js')).toBeTruthy();
  });

  it('shows no checkboxes and no Approve selected button (approve-inverted queue)', () => {
    setup({ queue: [] });
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByText('Approve selected')).toBeNull();
  });

  it('each result row shows its Queued status with a Don\'t apply toggle', () => {
    const onToggleExcluded = vi.fn();
    setup({ queue: [{ job_id: 'j1', excluded: 0 }, { job_id: 'j2', excluded: 0 }], onToggleExcluded });
    expect(screen.getAllByText('Queued')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: /don.t apply/i })[0]);
    expect(onToggleExcluded).toHaveBeenCalledWith('j1', true);
  });

  // Issue #242: unified wording — the chat says 'Don't apply', so the panel
  // state chip must too (no 'Excluded' vocabulary anywhere).
  it('excluded rows show the "Don\'t apply" state with a Re-include toggle', () => {
    const onToggleExcluded = vi.fn();
    setup({ queue: [{ job_id: 'j1', excluded: 0 }, { job_id: 'j2', excluded: 1 }], onToggleExcluded });
    // The state chip (not the row's "Don't apply" button on j1) reads
    // "Don't apply" — the chip is the span.apply-state element.
    const chip = document.querySelector<HTMLSpanElement>('.job-queue-status .apply-state.state-excluded');
    expect(chip?.textContent).toBe("Don't apply");
    expect(screen.queryByText('Excluded')).toBeNull();
    const buttons = screen.getAllByRole('button', { name: /re-include/i });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onToggleExcluded).toHaveBeenCalledWith('j2', false);
  });

  it('shows the empty state when no jobs', () => {
    render(<JobsModal open={true} jobs={[]} busy={false} onClose={() => {}} queue={[]} />);
    expect(screen.getByText(/No jobs yet/)).toBeTruthy();
  });

  // Issue #558 slice 1: a stale:true feed (cached snapshot served during an
  // outage) must be BADGED — stale results are never presented as live.
  it('shows a visible "stale feed" badge when the payload is stale', () => {
    setup({ stale: true, cachedAgeS: 900 });
    const badge = document.querySelector<HTMLElement>('.jobs-stale-badge');
    expect(badge).toBeTruthy();
    expect(badge!.textContent.toLowerCase()).toContain('stale feed');
    expect(badge!.textContent).toContain('15 min'); // 900s → human age
  });

  it('shows no stale badge on a live feed (stale absent/false)', () => {
    setup({});
    expect(document.querySelector('.jobs-stale-badge')).toBeNull();
    setup({ stale: false, cachedAgeS: null });
    expect(document.querySelector('.jobs-stale-badge')).toBeNull();
  });
});
