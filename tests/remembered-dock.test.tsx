// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { ApplyPanel } from '../src/renderer/ApplyPanel';

/**
 * Bug (v0.3.5 user report "everything looks scattered"): with an empty apply
 * queue and at least one remembered answer, ApplyPanel returns
 * <RememberedAnswers> bare — a static-positioned div becomes a flex child of
 * .app (display:flex row) and flex-shrink squeezes the 240px sidebar to ~88px,
 * clipping "Analytics"/"Settings" and overlapping the logo.
 *
 * Contract: the standalone RememberedAnswers panel must render inside a
 * positioned dock (.apply-remembered-dock) so it never participates in the
 * .app flex layout.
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
  it('renders standalone remembered answers inside a positioned dock, not bare in .app', async () => {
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
    await waitFor(() => expect(container.querySelector('.remembered')).not.toBeNull());
    const remembered = container.querySelector('.remembered')!;
    const dock = remembered.parentElement;
    // The dock wrapper exists and is the positioned container for the panel.
    expect(dock?.classList.contains('apply-remembered-dock')).toBe(true);
  });

  it('keeps the dock out of the .app flex layout (dock carries the positioning class)', async () => {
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
    await waitFor(() => expect(container.querySelector('.remembered')).not.toBeNull());
    // CSS guard: the dock must be position:fixed so it can never shrink flex
    // siblings. jsdom does not apply stylesheets, so assert the rule exists.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    );
    expect(css).toMatch(/\.apply-remembered-dock\s*\{[^}]*position:\s*fixed/);
  });
});
