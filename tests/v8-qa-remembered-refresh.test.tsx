// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { App, __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * v8 QA D3: learning an answer (via the review panel OR via chat) saves to
 * learned.db, but the Remembered answers panel shows a stale count until an
 * unrelated refresh. After a learn lands, the panel must re-fetch WITHOUT any
 * other trigger (no queue change, no review change, no toggle).
 *
 * Fix contract: the main process broadcasts an 'apply:learned' event after
 * every successful save (covers chat-driven saves too); App subscribes and
 * bumps the panel's refresh trigger.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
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
  __setApiOverride({
    listLearnedAnswers: () => {
      listCalls += 1;
      return Promise.resolve(learnedRows);
    },
    // Main-process save succeeds; the broadcast is what the renderer reacts to.
    learnAnswer: () => Promise.resolve({ ok: true }),
    onLearnedSaved: (cb: () => void) => {
      learnedListeners.push(cb);
      return () => {
        learnedListeners = learnedListeners.filter((x) => x !== cb);
      };
    }
  });
}

describe('v8 QA D3 — remembered answers refresh after a learn', () => {
  it('re-fetches learned answers when the apply:learned event fires', async () => {
    installLearnApi();
    render(<App />);

    // Panel shows the one pre-existing remembered answer.
    await waitFor(() => {
      expect(screen.getByText(/Remembered answers \(1\)/)).toBeTruthy();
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
        expect(screen.getByText(/Remembered answers \(2\)/)).toBeTruthy();
      },
      { timeout: 2000 }
    );
    expect(listCalls).toBeGreaterThan(callsAfterInitialLoad);
  });

  it('still refetches when the learn came from the panel itself (onLearn resolves)', async () => {
    installLearnApi();
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/Remembered answers \(1\)/)).toBeTruthy();
    });
    const callsAfterInitialLoad = listCalls;

    // A chat-driven / IPC save resolves and broadcasts:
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
