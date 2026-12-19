// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyPanel } from '../src/renderer/ApplyPanel';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

/**
 * Issue #188 — failed application rows have no remove/dismiss; Retry is the
 * only action and dead rows clog the queue forever.
 *
 * Contract:
 * - ApplyStore.removeRow(jobId) deletes the row entirely (terminal states
 *   only — a queued/filling row must never be removable).
 * - ApplyPanel failed rows show a Remove action (next to Retry) wired to
 *   onRemove; the row disappears from the list.
 * - Submitted rows keep history (never removable) — same rule as the sweep.
 */

const dirs: string[] = [];
afterEach(() => {
  cleanup();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-row-remove-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}

const J = (id: string, title: string) => ({
  id,
  title,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse'
});

describe('#188 ApplyStore.removeRow', () => {
  it('removes a failed row entirely', async () => {
    const s = await tmpStore();
    s.enqueue(J('j1', 'Engineer'));
    s.setState('j1', 'failed', 'nope');
    s.removeRow('j1');
    expect(s.getByJobId('j1')).toBeUndefined();
    expect(s.list()).toHaveLength(0);
  });

  it('refuses to remove queued/filling rows (only terminal states)', async () => {
    const s = await tmpStore();
    s.enqueue(J('j1', 'Engineer'));
    expect(() => s.removeRow('j1')).toThrow(/queued/);
    s.setState('j1', 'filling');
    expect(() => s.removeRow('j1')).toThrow(/filling|not.*terminal/i);
  });

  it('refuses to remove submitted rows (history stays)', async () => {
    const s = await tmpStore();
    s.enqueue(J('j1', 'Engineer'));
    s.setState('j1', 'failed', 'x'); // queued -> failed
    s.setState('j1', 'queued'); // failed -> queued (retry)
    s.setState('j1', 'filling'); // queued -> filling
    s.setState('j1', 'awaiting-review'); // filling -> awaiting-review
    s.setState('j1', 'submitted'); // awaiting-review -> submitted
    expect(() => s.removeRow('j1')).toThrow(/submitted|history/i);
  });

  it('removes cancelled rows too (also terminal)', async () => {
    const s = await tmpStore();
    s.enqueue(J('j1', 'Engineer'));
    s.setState('j1', 'filling');
    s.setState('j1', 'cancelled'); // filling -> cancelled (v12 D3)
    s.removeRow('j1');
    expect(s.getByJobId('j1')).toBeUndefined();
  });
});

describe('#188 ApplyPanel remove action', () => {
  const baseRow = {
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://ats.example/j1',
    source: 'greenhouse',
    state: 'failed' as const,
    error: 'could not fill any fields'
  };

  function renderPanel(over: Partial<Parameters<typeof ApplyPanel>[0]> = {}) {
    return render(
      React.createElement(ApplyPanel, {
        queue: [baseRow],
        review: null,
        onStart: () => {},
        onSubmit: () => {},
        onRetry: () => {},
        onLearn: () => {},
        onRemove: () => {},
        ...over
      })
    );
  }

  it('failed rows show a Remove action next to Retry', () => {
    renderPanel();
    expect(screen.getByTestId('remove-j1')).toBeTruthy();
    expect(screen.getByTestId('retry-j1')).toBeTruthy();
  });

  it('clicking Remove calls onRemove(jobId)', () => {
    const onRemove = vi.fn();
    renderPanel({ onRemove });
    fireEvent.click(screen.getByTestId('remove-j1'));
    expect(onRemove).toHaveBeenCalledWith('j1');
  });

  it('queued rows show no Remove action', () => {
    renderPanel({ queue: [{ ...baseRow, state: 'queued' }] });
    expect(screen.queryByTestId('remove-j1')).toBeNull();
  });
});

// vi import for the renderPanel tests
import { vi } from 'vitest';
