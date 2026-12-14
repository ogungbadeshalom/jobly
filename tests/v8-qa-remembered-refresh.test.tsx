// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import React from 'react';
import { RememberedTab } from '../src/renderer/RememberedTab';

/**
 * v8 QA D3: learning an answer (via the review panel OR via chat) saves to
 * learned.db, but the Remembered answers panel showed a stale count until an
 * unrelated refresh. After a learn lands, the panel must re-fetch WITHOUT any
 * other trigger.
 *
 * Issue #148 update: the panel moved from the chat area to Settings →
 * "Remembered answers" (RememberedTab). Same refresh contract — the main
 * process broadcasts 'apply:learned' after every successful save; the tab
 * subscribes via onLearnedSaved and re-fetches.
 */

afterEach(() => {
  cleanup();
});

let listCalls: number;
let learnedRows: { id: number; question: string; answer: string; created_at: string }[];
let learnedListeners: (() => void)[];

function fireLearnedSaved(): void {
  for (const l of learnedListeners) l();
}

function installLearnApi(): void {
  listCalls = 0;
  learnedListeners = [];
  learnedRows = [
    { id: 1, question: 'Are you authorized to work?', answer: 'Yes', created_at: '2026-01-01' }
  ];
  (globalThis as unknown as { window: Record<string, unknown> }).window.jobly = {
    listLearnedAnswers: () => {
      listCalls += 1;
      return Promise.resolve(learnedRows);
    },
    deleteLearnedAnswer: () => Promise.resolve({ ok: true }),
    onLearnedSaved: (cb: () => void) => {
      learnedListeners.push(cb);
      return () => {
        learnedListeners = learnedListeners.filter((x) => x !== cb);
      };
    }
  };
}

describe('v8 QA D3 — remembered answers refresh after a learn (#148 tab)', () => {
  it('re-fetches learned answers when the apply:learned event fires', async () => {
    installLearnApi();
    render(React.createElement(RememberedTab, { onFlash: () => {} }));

    // Tab shows the one pre-existing remembered answer.
    await waitFor(() => {
      expect(document.body.textContent).toContain('Are you authorized to work?');
    });
    const callsAfterInitialLoad = listCalls;

    // Main process saved the salary answer and broadcast the event —
    // no queue change, no review change, no toggle.
    learnedRows = [
      ...learnedRows,
      { id: 2, question: 'What is your expected salary range?', answer: '$120,000 - $140,000', created_at: '2026-12-06' }
    ];
    fireLearnedSaved();

    await waitFor(
      () => {
        expect(document.body.textContent).toContain('What is your expected salary range?');
      },
      { timeout: 2000 }
    );
    expect(listCalls).toBeGreaterThan(callsAfterInitialLoad);
  });

  it('still refetches on a second broadcast (live, no remount)', async () => {
    installLearnApi();
    render(React.createElement(RememberedTab, { onFlash: () => {} }));
    await waitFor(() => {
      expect(document.body.textContent).toContain('Are you authorized to work?');
    });
    const callsAfterInitialLoad = listCalls;

    learnedRows = [
      ...learnedRows,
      { id: 2, question: 'Q2?', answer: 'A2', created_at: '2026-12-06' }
    ];
    fireLearnedSaved();

    await waitFor(() => {
      expect(listCalls).toBeGreaterThan(callsAfterInitialLoad);
    });
  });
});
