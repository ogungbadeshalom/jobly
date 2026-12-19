// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * v8 QA D3 + issue #148: learning an answer (via the review panel OR via
 * chat) saves to learned.db. The remembered-answers surface now lives in
 * Settings (issue #148 relocation) — it must re-fetch WITHOUT any other
 * trigger (no queue change, no review change, no toggle) when the
 * apply:learned broadcast fires, and deletion must work in the tab.
 *
 * Fix contract: the main process broadcasts an 'apply:learned' event after
 * every successful save/delete; the Settings tab subscribes and re-fetches.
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
      return Promise.resolve([...learnedRows]);
    },
    deleteLearnedAnswer: (id: number) => {
      learnedRows = learnedRows.filter((r) => r.id !== id);
      return Promise.resolve({ ok: true });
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

async function openRememberedTab(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: /^settings$/i }));
  fireEvent.click(await screen.findByRole('tab', { name: /remembered answers/i }));
}

describe('v8 QA D3 + issue #148 — remembered answers refresh after a learn', () => {
  it('re-fetches learned answers when the apply:learned event fires', async () => {
    installLearnApi();
    render(<App />);
    await openRememberedTab();

    // Tab shows the one pre-existing remembered answer.
    await waitFor(() => {
      expect(screen.getByText(/Are you authorized to work/)).toBeTruthy();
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
        expect(screen.getByText(/expected salary range/)).toBeTruthy();
      },
      { timeout: 2000 }
    );
    expect(listCalls).toBeGreaterThan(callsAfterInitialLoad);
  });

  it('deletes a remembered answer from the tab and refreshes', async () => {
    installLearnApi();
    render(<App />);
    await openRememberedTab();

    await waitFor(() => {
      expect(screen.getByText(/Are you authorized to work/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(screen.queryByText(/Are you authorized to work/)).toBeNull();
    });
    expect(learnedRows).toHaveLength(0);
  });

  it('shows an empty state when there are no remembered answers', async () => {
    installLearnApi();
    learnedRows = [];
    render(<App />);
    await openRememberedTab();
    await waitFor(() => {
      expect(screen.getByText(/No remembered answers yet/)).toBeTruthy();
    });
  });
});
