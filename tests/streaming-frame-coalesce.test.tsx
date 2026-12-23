// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
void cleanup; void render; void screen; void waitFor;
import { CoalescedDeltaBuffer, WORDS_PER_FRAME } from '../src/renderer/coalesced-delta-buffer';
import { MessageRowView, MemoizedMessageRow } from '../src/renderer/message-row';

/**
 * Issue #183 — chat typing animation choppy/janky.
 *
 * Root cause: every streamed delta triggered a synchronous setMessages →
 * full message-list re-render. Fast streams fire many deltas per animation
 * frame, so React re-rendered (and re-parsed assistant markdown) far more
 * often than 60×/s — visibly janky typing.
 *
 * Fix contract:
 * 1. CoalescedDeltaBuffer: deltas buffer and flush at most once per
 *    animation frame (rAF batching). Content never goes backwards; a final
 *    flush is guaranteed when the stream ends.
 * 2. MemoizedMessageRow: re-renders only when its own content changes —
 *    a streaming last row no longer re-renders every earlier row.
 *
 * SmoothStream upgrade (issue #261-adjacent): the reveal now follows the AI
 * SDK smoothStream pattern — text is revealed at WORD BOUNDARIES only (never
 * mid-word mid-frame) at the rAF cadence (~16ms, within the 10–20ms band),
 * with a per-frame cap so a backlog that built up while the window was hidden
 * catches up over several frames instead of dumping at once. Reduced motion
 * bypasses the reveal entirely (instant, no streaming animation).
 */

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

afterEach(() => {
  cleanup();
});

describe('CoalescedDeltaBuffer (#183)', () => {
  it('buffers rapid deltas and flushes once per animation frame', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));

    buf.push('He');
    buf.push('llo ');
    buf.push('wo');
    // nothing flushed yet — no rAF tick happened
    expect(seen).toHaveLength(0);
    tick();
    // SmoothStream: the frame flush stops at the last word boundary — the
    // trailing partial word "wo" is NOT revealed mid-frame.
    expect(seen).toEqual(['Hello ']);

    buf.push('rld');
    tick();
    // "world" is still an incomplete word — nothing new revealed this frame.
    expect(seen).toEqual(['Hello ']);
    buf.dispose();
    // stream end delivers the final word whole
    expect(seen).toEqual(['Hello ', 'Hello world']);
    vi.unstubAllGlobals();
  });

  it('never reveals a partial word: a flush stops at the last completed boundary', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    let current = '';
    const buf = new CoalescedDeltaBuffer((content) => { current = content; });
    buf.push('one two thr');
    tick();
    // Issue #355 pace budget: 1 word per frame at steady backlog
    expect(current).toBe('one ');
    expect(current.endsWith('thr')).toBe(false);
    // the held-back tail completes the word; the next frame reveals the
    // next steady-pace whole word
    buf.push('ee four ');
    tick();
    expect(current).toBe('one two ');
    buf.dispose();
    expect(current).toBe('one two three four ');
    vi.unstubAllGlobals();
  });

  it('flushes a partial word whole when the stream ends (dispose tail guarantee)', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    let current = '';
    const buf = new CoalescedDeltaBuffer((content) => { current = content; });
    buf.push('streaming text');
    tick();
    expect(current).toBe('streaming ');
    // dispose delivers the (now complete) tail word whole — nothing dropped
    buf.dispose();
    expect(current).toBe('streaming text');
    tick();
    expect(current).toBe('streaming text');
    vi.unstubAllGlobals();
  });

  it('dispose() flushes pending content immediately (stream end guarantee)', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    buf.push('final chunk');
    buf.dispose();
    expect(seen).toEqual(['final chunk']);
    // ticks after dispose do nothing
    tick();
    expect(seen).toEqual(['final chunk']);
    vi.unstubAllGlobals();
  });

  it('content never goes backwards (monotonic append)', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    let current = '';
    const buf = new CoalescedDeltaBuffer((content) => { current = content; });
    buf.push('abc');
    tick();
    buf.push('def');
    buf.dispose();
    expect(current).toBe('abcdef');
    vi.unstubAllGlobals();
  });

  it('issue #365: a pending tail containing a newline flushes instead of throwing on m[1]', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    // Multi-line reply: a word, a newline, then a partial next line. The old
    // reveal regex /^(.*?)(\S*)$/ cannot match a string containing '\n'
    // ('.' excludes line terminators, '$' is end-of-input-only), so exec()
    // returned null and m[1] threw — once per frame for the whole stream.
    buf.push('tip one\n');
    buf.push('tip tw');
    expect(() => tick()).not.toThrow();
    // steady pace reveals 1 whole word; 'one\n' stays pending, 'tw' is held.
    expect(seen).toEqual(['tip ']);
    for (let f = 0; f < 10 && seen[seen.length - 1] !== 'tip one\n'; f++) tick();
    expect(seen).toEqual(['tip ', 'tip one\n']);
    buf.dispose();
    // dispose dumps everything whole — tail is never eaten
    expect(seen).toEqual(['tip ', 'tip one\n', 'tip one\ntip tw']);
    vi.unstubAllGlobals();
  });

  it('catches up on focus gradually: a backlog reveals over frames, not one dump', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    // Hidden window: deltas piled up for many frames without ticking.
    const full = Array.from({ length: 40 }, (_, i) => `word${i} `).join('');
    for (let i = 0; i < 40; i++) buf.push(`word${i} `);
    // One tick back on screen: bounded reveal, NOT all 40 words at once.
    // Issue #355 pace budget: 40-word backlog is under the 60-word burst
    // threshold → steady 1 word on the first frame.
    tick();
    expect(seen).toHaveLength(1);
    const words = seen[0].trim().split(' ').length;
    expect(words).toBe(WORDS_PER_FRAME);
    // ...and subsequent frames drain the rest monotonically (last 0-40
    // backlog words drain at burst pace, so ≈13-40 frames total).
    for (let f = 0; f < 50 && seen[seen.length - 1] !== full; f++) tick();
    expect(seen[seen.length - 1]).toBe(full);
    // every flush strictly grows
    for (let i = 1; i < seen.length; i++) expect(seen[i].startsWith(seen[i - 1])).toBe(true);
    buf.dispose();
    vi.unstubAllGlobals();
  });
});

describe('SmoothStream reduced-motion passthrough (#261-adjacent)', () => {
  it('reveals everything immediately, no word-boundary hold-back', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    let current = '';
    const buf = new CoalescedDeltaBuffer((content) => { current = content; }, undefined, undefined, {
      reducedMotion: true
    });
    buf.push('partial word mid-');
    tick();
    expect(current).toBe('partial word mid-');
    buf.dispose();
    vi.unstubAllGlobals();
  });
});

describe('MemoizedMessageRow (#183)', () => {
  const baseRows = [
    { role: 'user', content: 'hi there' },
    { role: 'assistant', content: 'first reply' }
  ];

  it('does not re-render earlier rows when the last row streams', () => {
    const renders: string[] = [];
    const RowSpy = (props: { content: string }) => {
      renders.push(props.content);
      return React.createElement('div', null, props.content);
    };
    const rows = baseRows.map((m) => ({ ...m }));
    const { rerender } = render(
      React.createElement(
        'div',
        null,
        rows.map((m, i) =>
          React.createElement(MemoizedMessageRow, {
            key: i,
            role: m.role,
            content: m.content,
            as: RowSpy
          })
        )
      )
    );
    const rendersBefore = renders.length;
    // stream a delta into the LAST row only — earlier rows' props unchanged
    rows[1] = { role: 'assistant', content: 'first reply!' };
    rerender(
      React.createElement(
        'div',
        null,
        rows.map((m, i) =>
          React.createElement(MemoizedMessageRow, {
            key: i,
            role: m.role,
            content: m.content,
            as: RowSpy
          })
        )
      )
    );
    // only the changed row re-rendered; the user row did not
    const userRowRerenders = renders.filter((c) => c === 'hi there').length;
    expect(userRowRerenders).toBe(1); // rendered once at mount, never again
    expect(renders.length).toBeGreaterThan(rendersBefore);
  });

  it('re-renders when its own content actually changes', () => {
    const renders: string[] = [];
    const RowSpy = (props: { content: string }) => {
      renders.push(props.content);
      return React.createElement('div', null, props.content);
    };
    const { rerender } = render(
      React.createElement(MessageRowView, { role: 'assistant', content: 'v1', as: RowSpy })
    );
    rerender(React.createElement(MessageRowView, { role: 'assistant', content: 'v2', as: RowSpy }));
    expect(renders).toEqual(['v1', 'v2']);
  });
});
