// @vitest-environment jsdom
// r33 — the grouped run-status card (the owner-approved Option A from
// docs/mockups/run-status-options.html). ONE Plan-style card replaces the
// scattered cluster in the chat transcript: the bare "Detach" link, the
// jammed "Failed ✗Joko" header, the "Needs you ⏸" line, the "Stop run"
// link footer. Header = the featured row's glyph + title + status pill
// (Running=purple, Needs you=amber, Failed=red, Unknown=gray); a context
// line per state; a divider; then status chips (statuses first) and the
// real [⤢ Detach] [■ Stop run] buttons (actions last, not underlined
// links). The expandable body keeps the live activity + the inline
// needs-you blocker — behavior identical, presentation only.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import RunStatusCard, { featuredRowFor } from '../src/renderer/RunStatusCard';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

afterEach(() => cleanup());

const row = (over: Partial<ApplicationRowView>): ApplicationRowView => ({
  job_id: 'j1',
  title: 'Software Engineer, Full-Stack',
  company: 'Joko',
  url: '',
  source: '',
  state: 'queued',
  error: '',
  ...over
});

describe('featured row selection (the card header shows the row that needs attention)', () => {
  it('prefers needs-you, then filling, then unknown, then failed, then queued', () => {
    const rows = [
      row({ job_id: 'f', state: 'failed', company: 'FailCo' }),
      row({ job_id: 'q', state: 'queued', company: 'QueueCo' }),
      row({ job_id: 'n', state: 'awaiting-review', company: 'NeedCo' }),
      row({ job_id: 'g', state: 'filling', company: 'FillCo' })
    ];
    expect(featuredRowFor(rows)!.company).toBe('NeedCo');
    expect(
      featuredRowFor([
        row({ job_id: 'f', state: 'failed', company: 'FailCo' }),
        row({ job_id: 'g', state: 'filling', company: 'FillCo' })
      ])!.company
    ).toBe('FillCo');
    expect(
      featuredRowFor([
        row({ job_id: 'f', state: 'failed', company: 'FailCo' }),
        row({ job_id: 'u', state: 'unknown-submit', company: 'UnkCo' })
      ])!.company
    ).toBe('UnkCo');
  });
});

describe('RunStatusCard — one state per render', () => {
  it('RUNNING: the purple-tinted Running pill, the filling context line, Detach + Stop as real buttons', () => {
    const onStop = vi.fn();
    const onDetach = vi.fn();
    const { container } = render(
      <RunStatusCard
        rows={[row({ job_id: 'g', state: 'filling', company: 'Mochi Health', title: 'Backend Engineer' })]}
        runLive
        onStop={onStop}
        onDetach={onDetach}
      />
    );
    // The pill + the context line.
    expect(screen.getByText('Running')).toBeTruthy();
    expect(container.textContent).toContain('Filling the application form');
    // The header title renders in its OWN span — no jammed glyph.
    expect(screen.getByText('Mochi Health — Backend Engineer')).toBeTruthy();
    // The actions are real buttons, not links.
    const detach = screen.getByTestId('run-detach');
    const stop = screen.getByTestId('run-card-stop');
    expect(detach.tagName).toBe('BUTTON');
    expect(stop.tagName).toBe('BUTTON');
    expect(detach.textContent).toContain('Detach');
    expect(stop.textContent).toContain('Stop run');
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    fireEvent.click(detach);
    expect(onDetach).toHaveBeenCalledTimes(1);
  });

  it('NEEDS YOU: the amber pill, the paused context, the blocker input inline (auto-expanded)', () => {
    const onContinue = vi.fn();
    const { container } = render(
      <RunStatusCard
        rows={[row({ job_id: 'n', state: 'awaiting-review' })]}
        runLive
        blocker={{ jobId: 'n', kind: 'needs-user', message: 'Are you authorized to work in the US?' }}
        onContinue={onContinue}
      />
    );
    expect(screen.getByText('Needs you')).toBeTruthy();
    expect(container.textContent).toContain('Paused — waiting for you (the form is filled)');
    expect(screen.getByTestId('run-card-blocker')).toBeTruthy();
    fireEvent.change(screen.getByTestId('run-card-answer-input'), { target: { value: 'Yes' } });
    fireEvent.click(screen.getByTestId('run-card-answer-continue'));
    expect(onContinue).toHaveBeenCalledWith('n', 'Yes');
  });

  it('FAILED: the red pill, the failure reason as the context, and a non-featured failed row renders a spaced failed chip', () => {
    const { container } = render(
      <RunStatusCard
        rows={[
          row({ job_id: 'f1', state: 'awaiting-review', company: 'Joko', title: 'Software Engineer, Full-Stack' }),
          row({ job_id: 'f2', state: 'failed', company: 'Joko', title: 'SWE', error: 'could not fill any fields' })
        ]}
        runLive
      />
    );
    // The FEATURED row is the needs-you one — its pill and context; the
    // failed row renders as a chip (its reason surfaces when IT is featured —
    // covered by the failed-featured test in pr-run-cards).
    expect(screen.getByText('Needs you')).toBeTruthy();
    expect(container.textContent).toContain('Paused — waiting for you (the form is filled)');
    const chip = screen.getByTestId('rss-chip-f2');
    // THE JAM FIX: the glyph and the label are separated ("✕ Failed: Joko — SWE").
    expect(chip.textContent).toBe('✕ Failed: Joko — SWE');
    // The failure REASON renders when the failed row is featured (its context
    // line) — a non-featured failed row stays a compact chip per the mockup.
  });

  it('UNKNOWN: the gray pill, the verifying context — never rendered as success', () => {
    const { container } = render(
      <RunStatusCard rows={[row({ job_id: 'u', state: 'unknown-submit' })]} runLive />
    );
    expect(screen.getByText('Unknown')).toBeTruthy();
    expect(container.textContent).toContain('Outcome unknown — verifying submission');
    expect(container.textContent).not.toMatch(/Submitted ✓/);
  });

  it('statuses come first, actions last — and the Stop button renders even when the run is not live', () => {
    const { container } = render(
      <RunStatusCard
        rows={[
          row({ job_id: 'g', state: 'filling', company: 'A', title: 'T1' }),
          row({ job_id: 'q', state: 'queued', company: 'B', title: 'T2' })
        ]}
        runLive={false}
        onStop={() => {}}
      />
    );
    expect(screen.queryByTestId('run-detach')).toBeNull();
    expect(screen.getByTestId('run-card-stop')).toBeTruthy();
    const chips = container.querySelector('.rss-chip-list')!;
    const actions = container.querySelector('.rss-actions')!;
    // Statuses first: the chips node precedes the actions node.
    expect(chips.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
