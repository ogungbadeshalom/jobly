// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { CoalescedDeltaBuffer } from '../src/renderer/coalesced-delta-buffer';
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
    expect(seen).toEqual(['Hello wo']);

    buf.push('rld');
    tick();
    expect(seen).toEqual(['Hello wo', 'Hello world']);
    buf.dispose();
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
