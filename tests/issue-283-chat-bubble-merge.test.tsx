// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, waitFor, fireEvent, screen, act } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';
import { CoalescedDeltaBuffer } from '../src/renderer/coalesced-delta-buffer';

/**
 * Issue #283 D3 — consecutive assistant replies merged into ONE live bubble.
 *
 * QA repro (black-box): send 2+ plain chat messages back-to-back; the last
 * assistant DOM row contains ALL assistant replies joined (DB rows stay
 * separate; switching conversations self-heals). So the persisted history is
 * right and this is a live-view state bug.
 *
 * Two live-view mechanisms conspire:
 *  1. The CoalescedDeltaBuffer's `accumulated` never resets between turns —
 *     turn 2's flushes deliver turn 1 + turn 2 text.
 *  2. The flush + the finalize step target "the last assistant row" BY ROLE,
 *     so a late delta from a finished turn (IPC dispatch can run after the
 *     sendMessage invoke reply) rewrites whatever row is last — the next
 *     turn's bubble. The merged row is never corrected afterwards.
 *
 * Fix contract: each turn's stream writes into ITS OWN row (a per-turn
 * stream target, keyed by message id semantics) and the buffer resets when a
 * new turn starts. Late deltas after the turn finalized are dropped instead
 * of merging into the next reply.
 */

beforeEach(() => resetApiOverrides());
afterEach(() => {
  cleanup();
  resetApiOverrides();
  vi.restoreAllMocks();
});

type DeltaCb = (conversationId: number, delta: string) => void;

const assistantTexts = (): string[] =>
  Array.from(document.querySelectorAll('.messages .msg.assistant .assistant-text')).map(
    (n) => n.textContent ?? ''
  );

let deltaCb: DeltaCb | null = null;

async function renderEmptyConversation(): Promise<void> {
  __setApiOverride({
    listConversations: () => Promise.resolve([{ id: 5, title: 'C', created_at: 'now' }]),
    createConversation: () => Promise.resolve({ id: 5, title: '' }),
    loadConversation: () =>
      Promise.resolve({ conversation: { id: 5, title: 'C' }, messages: [] }),
    onDelta: (fn: DeltaCb) => {
      deltaCb = fn;
      return () => {};
    }
  });
  render(React.createElement(App));
  await waitFor(() => expect(deltaCb).toBeTruthy());
}

async function send(turn: number, text: string): Promise<void> {
  const input = screen.getByTestId('composer-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByTestId('composer-send'));
  await waitFor(() =>
    expect(document.querySelectorAll('.messages .msg.user').length).toBe(turn)
  );
}

describe('issue #283 D3 — live bubbles never merge consecutive replies', () => {
  it('a new turn streaming never rewrites the previous reply row', async () => {
    // Each turn's sendMessage is held in flight while its deltas stream —
    // the real timeline (main streams over IPC before the invoke resolves).
    const gates: Array<() => void> = [];
    const hold = (): Promise<void> =>
      new Promise<void>((r) => {
        gates.push(r);
      });
    let turn = 0;
    const contents = ['first reply', 'second reply'];
    __setApiOverride({
      sendMessage: (async () => {
        const n = ++turn;
        await hold();
        return { assistant: { role: 'assistant', content: contents[n - 1] } };
      }) as unknown as () => Promise<unknown>
    });
    await renderEmptyConversation();

    // Turn 1 streams while in flight, then finalizes.
    await send(1, 'q1');
    await act(async () => {
      deltaCb!(5, 'first ');
      deltaCb!(5, 'reply');
    });
    // SmoothStream word-boundary contract: the trailing partial word ('reply',
    // no trailing whitespace yet) is held back mid-stream; the finalize
    // (gate release → sendMessage reply) delivers the full text wholesale.
    gates[0]();
    await waitFor(() => expect(assistantTexts()).toEqual(['first reply']));
    await waitFor(() => expect(assistantTexts()).toEqual(['first reply']));

    // Turn 2 streams — turn 1's row must stay untouched, and turn 2's text
    // must land in its OWN row (never merged with turn 1's).
    await send(2, 'q2');
    await act(async () => {
      deltaCb!(5, 'second ');
      deltaCb!(5, 'reply');
    });
    gates[1]();
    await waitFor(() => expect(assistantTexts()).toEqual(['first reply', 'second reply']));
  });

  it('a late delta from a finished turn never merges into the next reply (QA race)', async () => {
    let turn = 0;
    const contents = ['first reply', 'second reply'];
    __setApiOverride({
      sendMessage: (async () => {
        const n = ++turn;
        return { assistant: { role: 'assistant', content: contents[n - 1] } };
      }) as unknown as () => Promise<unknown>
    });
    await renderEmptyConversation();

    await send(1, 'q1');
    await act(async () => {
      deltaCb!(5, 'first ');
      deltaCb!(5, 'reply');
    });
    await waitFor(() => expect(assistantTexts()).toEqual(['first reply']));

    // The QA race: a trailing delta of the FINISHED stream dispatches after
    // turn 1 finalized (and possibly after turn 2 started). It must never
    // surface in either bubble — dropped at flush (turn over) or wiped by the
    // new turn's buffer reset, whichever wins the timing.
    await send(2, 'q2');
    await act(async () => {
      deltaCb!(5, 'trailing late chunk');
      deltaCb!(5, 'second ');
      deltaCb!(5, 'reply');
    });
    await waitFor(() => expect(assistantTexts()).toEqual(['first reply', 'second reply']));
  });
});

describe('CoalescedDeltaBuffer reset (#283 D3)', () => {
  function makeRaf(): { raf: (cb: () => void) => number; tick: () => void } {
    let cbs: Array<() => void> = [];
    const raf = (cb: () => void): number => {
      cbs.push(cb);
      return cbs.length;
    };
    const tick = () => {
      const run = cbs;
      cbs = [];
      for (const cb of run) cb();
    };
    return { raf, tick };
  }

  it('reset() clears accumulated text so a new turn starts empty', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    buf.push('turn one ');
    tick();
    buf.reset();
    buf.push('turn two');
    buf.dispose();
    // The post-reset flush must carry ONLY turn two's text.
    // Issue #355 pace budget: the pre-reset frame reveals 1 word (steady).
    expect(seen).toEqual(['turn ', 'turn two']);
    vi.unstubAllGlobals();
  });
});
