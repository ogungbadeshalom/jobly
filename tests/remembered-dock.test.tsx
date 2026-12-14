// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, waitFor, fireEvent } from '@testing-library/react';
import { ApplyPanel } from '../src/renderer/ApplyPanel';
import { RememberedTab } from '../src/renderer/RememberedTab';

/**
 * Issue #148 — remembered answers RELOCATED out of the main chat area.
 *
 * History: the v0.3.5 scatter bug had the standalone panel as a bare flex
 * child of .app (squeezed the sidebar to ~88px). PR #137 docked it
 * fixed-position over the chat area — which the user then rejected ("place
 * that somewhere else").
 *
 * NEW contract: the main-area dock is GONE. ApplyPanel's empty-queue branch
 * renders NOTHING in the chat area; the panel lives in Settings →
 * "Remembered answers" (RememberedTab) with full view/delete functionality.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const ROWS = [
  { id: 1, question: 'What is your notice period?', answer: '2 weeks', created_at: '2026-12-01' }
];

describe('remembered answers relocation (#148)', () => {
  it('ApplyPanel empty-queue branch renders NOTHING in the chat area', async () => {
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
    await waitFor(() =>
      expect(container.querySelector('.remembered')).toBeNull()
    );
    expect(container.querySelector('.apply-remembered-dock')).toBeNull();
  });

  it('the old fixed-position dock CSS is gone (nothing floats over chat)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/styles.css'),
      'utf8'
    );
    expect(css).not.toMatch(/\.apply-remembered-dock/);
  });

  it('RememberedTab lists rows with question + answer', async () => {
    vi.stubGlobal('window', Object.assign(window, {
      jobly: {
        listLearnedAnswers: vi.fn(() => Promise.resolve(ROWS)),
        deleteLearnedAnswer: vi.fn(),
        onLearnedSaved: vi.fn(() => () => {})
      }
    }));
    render(React.createElement(RememberedTab, { onFlash: () => {} }));
    await waitFor(() =>
      expect(document.querySelectorAll('.remembered-question').length).toBeGreaterThan(0)
    );
    expect(document.body.textContent).toContain('What is your notice period?');
    expect(document.body.textContent).toContain('2 weeks');
  });

  it('delete is two-step (arm then confirm) and calls the API on confirm', async () => {
    const deleteLearnedAnswer = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal('window', Object.assign(window, {
      jobly: {
        listLearnedAnswers: vi.fn(() => Promise.resolve(ROWS)),
        deleteLearnedAnswer,
        onLearnedSaved: vi.fn(() => () => {})
      }
    }));
    const { getByTestId } = render(React.createElement(RememberedTab, { onFlash: () => {} }));
    const btn = await waitFor(() => getByTestId('remembered-delete-1'));
    // first click arms
    fireEvent(btn, new MouseEvent('click', { bubbles: true }));
    expect(deleteLearnedAnswer).not.toHaveBeenCalled();
    expect(btn.textContent).toContain('Confirm');
    // second click confirms
    fireEvent(btn, new MouseEvent('click', { bubbles: true }));
    await waitFor(() => expect(deleteLearnedAnswer).toHaveBeenCalledWith(1));
  });

  it('refreshes live when the agent saves a new answer (onLearnedSaved push)', async () => {
    let pushHandler: (() => void) | null = null;
    const listLearnedAnswers = vi.fn(() => Promise.resolve(ROWS));
    vi.stubGlobal('window', Object.assign(window, {
      jobly: {
        listLearnedAnswers,
        deleteLearnedAnswer: vi.fn(),
        onLearnedSaved: vi.fn((h: () => void) => {
          pushHandler = h;
          return () => {};
        })
      }
    }));
    render(React.createElement(RememberedTab, { onFlash: () => {} }));
    await waitFor(() => expect(pushHandler).not.toBeNull());
    // agent saves a second answer
    listLearnedAnswers.mockReturnValue(
      Promise.resolve([
        ...ROWS,
        { id: 2, question: 'Are you authorized?', answer: 'Yes', created_at: '2026-12-14' }
      ])
    );
    pushHandler!();
    await waitFor(() =>
      expect(document.body.textContent).toContain('Are you authorized?')
    );
  });

  it('empty state renders a hint when nothing is remembered', async () => {
    vi.stubGlobal('window', Object.assign(window, {
      jobly: {
        listLearnedAnswers: vi.fn(() => Promise.resolve([])),
        deleteLearnedAnswer: vi.fn(),
        onLearnedSaved: vi.fn(() => () => {})
      }
    }));
    render(React.createElement(RememberedTab, { onFlash: () => {} }));
    await waitFor(() =>
      expect(document.body.textContent).toContain('Nothing remembered yet')
    );
  });
});


