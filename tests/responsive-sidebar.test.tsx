// @vitest-environment jsdom
// Issue #136 regression: the sidebar must never disappear on window resize.
//
// Root cause (reported on v0.3.5): the sidebar has a fixed 240px width and the
// chat column has intrinsic min-content widths, so below ~640 CSS px the flex
// row overflows the viewport; the sidebar is pushed/clipped off-screen and the
// whole UI stops adapting to window size / resolution changes.
//
// Fix contract tested here:
//   1. The sidebar element is always present in the DOM at every width.
//   2. Below the breakpoint the sidebar auto-collapses to the existing icon
//      rail — it is never display:none'd or removed, and the expand toggle
//      stays reachable.
//   3. Expanding in narrow mode overlays the chat instead of squeezing it.
//   4. Resizing back to a wide window restores the normal sidebar and clears
//      the overlay (the user's manual collapse preference is untouched).
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides } from './app-test-helpers';

function setWindowWidth(px: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: px });
  // fireEvent wraps dispatch in act() so React state updates flush.
  fireEvent(window, new Event('resize'));
}

function renderApp(): React.ReactElement {
  return React.createElement(App);
}

afterEach(() => {
  cleanup();
  resetApiOverrides();
  setWindowWidth(1100);
});

describe('responsive sidebar (issue #136)', () => {
  it('keeps the sidebar in the DOM at every width', async () => {
    const { container } = await import('./app-test-helpers').then((h) => {
      render(h.renderApp());
      return { container: document.body };
    });
    for (const width of [1100, 900, 640, 500, 400, 300, 200]) {
      setWindowWidth(width);
      expect(container.querySelector('.sidebar'), `width ${width}`).not.toBeNull();
    }
  });

  it('auto-collapses to the icon rail below the breakpoint, toggle reachable', async () => {
    const helpers = await import('./app-test-helpers');
    const { container } = render(helpers.renderApp());
    // wide: normal sidebar, not collapsed
    const aside = () => document.querySelector('aside.sidebar') as HTMLElement;
    expect(aside().className).not.toContain('collapsed');
    // narrow: collapsed rail with the existing expand toggle reachable
    setWindowWidth(400);
    expect(aside().className).toContain('collapsed');
    expect(aside().className).toContain('narrow');
    expect(container.querySelector('.sidebar')).not.toBeNull();
    const toggle = screen.getByRole('button', { name: /expand sidebar/i });
    expect(toggle.getAttribute('aria-label')).toMatch(/expand sidebar/i);
  });

  it('re-expands as an overlay when toggled in narrow mode', async () => {
    const helpers = await import('./app-test-helpers');
    render(helpers.renderApp());
    setWindowWidth(400);
    fireEvent.click(screen.getByRole('button', { name: /expand sidebar/i }));
    const aside = document.querySelector('aside.sidebar') as HTMLElement;
    // expanded narrow mode: no longer collapsed; overlays rather than squeezing
    expect(aside.className).not.toContain('collapsed');
    expect(aside.className).toContain('overlay');
    // content stays reachable in the expanded overlay
    expect(aside.textContent).toContain('New chat');
    // toggle again re-collapses the rail
    fireEvent.click(screen.getByRole('button', { name: /collapse sidebar/i }));
    expect((document.querySelector('aside.sidebar') as HTMLElement).className).toContain('collapsed');
  });

  it('restores the normal sidebar when the window becomes wide again', async () => {
    const helpers = await import('./app-test-helpers');
    render(helpers.renderApp());
    setWindowWidth(300);
    expect((document.querySelector('aside.sidebar') as HTMLElement).className).toContain('collapsed');
    setWindowWidth(1100);
    const aside = document.querySelector('aside.sidebar') as HTMLElement;
    expect(aside.className).not.toContain('collapsed');
    expect(aside.className).not.toContain('overlay');
    expect(aside.className).not.toContain('narrow');
  });
});
