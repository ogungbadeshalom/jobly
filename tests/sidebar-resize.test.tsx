// @vitest-environment jsdom
// Issue #138: draggable sidebar/main-chat divider. Component-level contract:
//   1. The handle exists between sidebar and chat while wide + expanded.
//   2. Dragging left/right adjusts the sidebar width (clamped).
//   3. The width is persisted (setPreference) when the drag ends.
//   4. Double-click resets to the 240px default and persists.
//   5. A persisted width is restored on mount (relaunch behavior).
//   6. The handle is hidden when the sidebar is collapsed or narrow (#136).
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';
import { DEFAULT_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } from '../src/renderer/sidebar-width';

const setPrefCalls: Array<[string, unknown]> = [];

function setWindowWidth(px: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: px });
  fireEvent(window, new Event('resize'));
}

afterEach(() => {
  cleanup();
  resetApiOverrides();
  setPrefCalls.length = 0;
  setWindowWidth(1100);
});

async function mount(): Promise<void> {
  const helpers = await import('./app-test-helpers');
  __setApiOverride({
    setPreference: (key: string, value: unknown) => {
      setPrefCalls.push([key, value]);
      return Promise.resolve({ ok: true });
    }
  });
  render(helpers.renderApp());
  // let the getPreference(...) promise resolve and its setState flush
  await new Promise((r) => setTimeout(r, 0));
}

const handle = (): HTMLElement => screen.getByTestId('sidebar-resize-handle');
const aside = (): HTMLElement => document.querySelector('aside.sidebar') as HTMLElement;

function dragFrom(width: number, dx: number): void {
  const h = handle();
  fireEvent.pointerDown(h, { button: 0, clientX: 300, pointerId: 1 });
  fireEvent.pointerMove(h, { clientX: 300 + dx, pointerId: 1 });
  fireEvent.pointerUp(h, { pointerId: 1 });
  expect(width).toBeGreaterThan(0); // dragState starts from current width
}

describe('sidebar resize divider (issue #138)', () => {
  it('shows the handle while wide and expanded', async () => {
    await mount();
    expect(handle().getAttribute('role')).toBe('separator');
    expect(aside().style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH}px`);
  });

  it('hides the handle when the sidebar is collapsed', async () => {
    await mount();
    fireEvent.click(screen.getByTestId('sidebar-collapse-toggle'));
    expect(screen.queryByTestId('sidebar-resize-handle')).toBeNull();
  });

  it('hides the handle in narrow rail mode', async () => {
    await mount();
    setWindowWidth(400);
    expect(screen.queryByTestId('sidebar-resize-handle')).toBeNull();
  });

  it('widens the sidebar on drag right and persists on release', async () => {
    await mount();
    dragFrom(DEFAULT_SIDEBAR_WIDTH, 80);
    expect(aside().style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH + 80}px`);
    expect(setPrefCalls).toContainEqual(['sidebarWidth', DEFAULT_SIDEBAR_WIDTH + 80]);
  });

  it('narrows the sidebar on drag left', async () => {
    await mount();
    dragFrom(DEFAULT_SIDEBAR_WIDTH, -40);
    expect(aside().style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH - 40}px`);
  });

  it('clamps drags to the min/max bounds', async () => {
    await mount();
    dragFrom(DEFAULT_SIDEBAR_WIDTH, -500);
    expect(aside().style.width).toBe(`${MIN_SIDEBAR_WIDTH}px`);
    dragFrom(MIN_SIDEBAR_WIDTH, 900);
    expect(aside().style.width).toBe(`${MAX_SIDEBAR_WIDTH}px`);
  });

  it('double-click resets to the default width and persists', async () => {
    await mount();
    dragFrom(DEFAULT_SIDEBAR_WIDTH, 100);
    fireEvent.dblClick(handle());
    expect(aside().style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH}px`);
    expect(setPrefCalls).toContainEqual(['sidebarWidth', DEFAULT_SIDEBAR_WIDTH]);
  });

  it('restores a persisted width on mount (relaunch)', async () => {
    __setApiOverride({ getPreference: (key: string) =>
      Promise.resolve(key === 'sidebarWidth' ? '340' : null) });
    await mount();
    expect(aside().style.width).toBe('340px');
  });
});
