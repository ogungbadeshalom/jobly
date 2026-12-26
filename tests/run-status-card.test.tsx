// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { render, screen, fireEvent } from '@testing-library/react';
import RunStatusCard, { clusterStateFor } from '../src/renderer/RunStatusCard';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

function row(state: ApplicationRowView['state'], job_id: string, title = 'Software Engineer', company = 'Joko'): ApplicationRowView {
  return { job_id, state, title, company, url: 'https://x', source: 'ashby' } as unknown as ApplicationRowView;
}

describe('RunStatusCard (Option A — the grouped run-status card)', () => {
  afterEach(cleanup);
  it('renders ONE card with the head, the pill, the ctx, the per-job chips, and the actions', () => {
    const rows = [row('failed', 'j1'), row('awaiting-review', 'j2'), row('queued', 'j3')];
    render(
      <RunStatusCard
        rows={rows}
        runId='run-9'
        activeJobId='j2'
        runLive={true}
        onDetach={() => {}}
        onStop={() => {}}
      />
    );
    expect(screen.getByTestId('run-status-card')).toBeTruthy();
    // the pill reflects the aggregate: a needs-user row wins
    expect(screen.getByText('Needs you ⏸')).toBeTruthy();
    // the per-job chips are labeled (icon + label, never a jammed glyph)
    const chipText = (jid: string) =>
      (screen.getByTestId(`run-chip-${jid}`).textContent || '').replace(/\s+/g, ' ');
    expect(chipText('j1')).toContain('Failed');
    expect(chipText('j1')).toContain('Joko');
    expect(chipText('j2')).toContain('Needs you');
    expect(chipText('j3')).toContain('Queued');
    // the actions: statuses first, actions last
    expect(screen.getByTestId('run-status-detach')).toBeTruthy();
    expect(screen.getByTestId('run-status-stop')).toBeTruthy();
  });

  it('the needs-user blocker renders the answer input + continue INSIDE the card', () => {
    const onContinue = vi.fn();
    const rows = [row('awaiting-review', 'j2')];
    render(
      <RunStatusCard
        rows={rows}
        runId='run-9'
        runLive={true}
        blocker={{ jobId: 'j2', message: 'CAPTCHA — solve it in the review browser' }}
        onContinue={onContinue}
      />
    );
    const input = screen.getByTestId('run-status-answer-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'done' } });
    fireEvent.click(screen.getByTestId('run-status-answer-continue'));
    expect(onContinue).toHaveBeenCalledWith('j2', 'done');
  });

  it('clusterStateFor: the priority needs-user > filling > unknown > failed > done', () => {
    expect(clusterStateFor([row('queued', 'a')])).toBe('filling');
    expect(clusterStateFor([row('awaiting-review', 'a')])).toBe('needs-user');
    expect(clusterStateFor([row('failed', 'a'), row('submitted', 'b')])).toBe('failed');
    expect(clusterStateFor([row('submitted', 'a'), row('interview', 'b')])).toBe('done');
    expect(clusterStateFor([row('unknown-submit', 'a')])).toBe('unknown-submit');
  });

  it('the done state: all terminal-success rows render the green pill + the submitted chips', () => {
    const rows = [row('submitted', 'a'), row('interview', 'b')];
    render(<RunStatusCard rows={rows} runId='run-2' runLive={false} />);
    expect(screen.getByText('Done ✓')).toBeTruthy();
    expect(screen.queryByTestId('run-status-stop')).toBeNull();
  });

  it('the failed state: the red pill + the Stop run absent when not live', () => {
    const rows = [row('failed', 'a')];
    render(<RunStatusCard rows={rows} runId='run-3' runLive={false} />);
    expect(screen.getByText('Failed ✗')).toBeTruthy();
    expect(screen.queryByTestId('run-status-stop')).toBeNull();
  });
});
