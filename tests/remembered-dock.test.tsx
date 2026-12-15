// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { ApplyPanel } from '../src/renderer/ApplyPanel';

/**
 * Bug (v0.3.5 user report "everything looks scattered"): with an empty apply
 * queue and at least one remembered answer, ApplyPanel returns
 * <RememberedAnswers> bare — a static-positioned div becomes a flex child of
 * .app (display:flex row) and flex-shrink squeezes the 240px sidebar to ~88px.
 *
 * Issue #148 resolution: the Remembered answers surface now lives in the
 * Settings tab entirely — the ApplyPanel never renders it, in any state.
 * Contract: no remembered-answers DOM may leak back into the chat area
 * (no bare panel, no dock wrapper), so the flex-squeeze bug cannot regress.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const ROWS = [
  { id: 1, question: 'What is your notice period?', answer: '2 weeks', created_at: '2026-12-01' }
];

describe('remembered answers dock (layout break regression)', () => {
  it('never renders remembered answers in the chat area, even with remembered rows loaded', async () => {
    vi.stubGlobal('window', Object.assign(window, {
      jobly: {
        listLearnedAnswers: vi.fn(() => Promise.resolve(ROWS)),
        deleteLearnedAnswer: vi.fn()
      }
    }));
    const { container } = render(
      <ApplyPanel
        queue={[]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onRetry={() => {}}
        onLearn={() => {}}
      />
    );
    // Issue #148: the panel is a Settings tab now — nothing renders at all,
    // bare or docked.
    await waitFor(() => expect(container.firstChild).toBeNull());
    expect(container.querySelector('.remembered')).toBeNull();
    expect(container.querySelector('.apply-remembered-dock')).toBeNull();
  });

  it('the dock CSS is gone (nothing left to keep out of the .app flex layout)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    );
    expect(css).not.toMatch(/\.apply-remembered-dock\s*\{/);
  });
});
