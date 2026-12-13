// @vitest-environment jsdom
// Issue #136 regression: the sidebar must never disappear on window resize.
// Root cause (reproduced in the built app): below ~530 CSS px the fixed 240px
// sidebar + the chat column's intrinsic min-width force horizontal overflow;
// an automatic rightward scroll then clips the sidebar off-screen entirely.
// Fix contract tested here:
//   1. The sidebar element is always present in the DOM at every width.
//   2. Below the breakpoint the sidebar collapses to an icon rail with a
//      toggle button — it is never display:none'd without a way back.
//   3. Expanding in narrow mode overlays the chat instead of squeezing it.
//   4. Resizing back to a wide window restores the normal sidebar.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { renderApp } from './app-test-helpers';

function setWindowWidth(px: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: px });
  // fireEvent wraps the dispatch in act() so React state updates flush.
  fireEvent(window, new Event('resize'));
}

describe('responsive sidebar (issue #136)', () => {
  beforeEach(() => {
    setWindowWidth(1100); // wide default
  });
  afterEach(() => {
    cleanup();
    setWindowWidth(1100);
  });

  it('keeps the sidebar in the DOM at every width', () => {
    const { container } = render(renderApp());
    for (const width of [1100, 900, 640, 500, 400, 300, 200]) {
      setWindowWidth(width);
      expect(container.querySelector('.sidebar'), `width ${width}`).not.toBeNull();
    }
  });

  it('collapses to a rail with a reopen toggle below the breakpoint', () => {
    render(renderApp());
    // wide: no toggle needed
    expect(screen.queryByRole('button', { name: /toggle sidebar/i })).toBeNull();
    // narrow: rail + toggle
    setWindowWidth(400);
    const aside = document.querySelector('aside.sidebar') as HTMLElement;
    expect(aside.className).toContain('collapsed');
    const toggle = screen.getByRole('button', { name: /toggle sidebar/i });
    expect(toggle).toBeInstanceOf(HTMLButtonElement);
  });

  it('re-expands as an overlay when the toggle is used in narrow mode', () => {
    const { container } = render(renderApp());
    setWindowWidth(400);
    fireEvent.click(screen.getByRole('button', { name: /toggle sidebar/i }));
    const aside = document.querySelector('aside.sidebar') as HTMLElement;
    // expanded narrow mode: no longer collapsed; overlays rather than squeezing
    expect(aside.className).not.toContain('collapsed');
    expect(aside.className).toContain('overlay');
    // and the conversation list content stays reachable
    expect(aside.textContent).toContain('New chat');
    // toggle again hides the overlay rail
    fireEvent.click(screen.getByRole('button', { name: /toggle sidebar/i }));
    expect(document.querySelector('aside.sidebar')!.className).toContain('collapsed');
    expect(container.querySelector('.sidebar')).not.toBeNull();
  });

  it('restores the normal sidebar when the window becomes wide again', () => {
    render(renderApp());
    setWindowWidth(300);
    expect(document.querySelector('aside.sidebar')!.className).toContain('collapsed');
    setWindowWidth(1100);
    const aside = document.querySelector('aside.sidebar') as HTMLElement;
    expect(aside.className).not.toContain('collapsed');
    expect(aside.className).not.toContain('overlay');
  });
});
