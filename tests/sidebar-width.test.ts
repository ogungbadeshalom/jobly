// Issue #138: draggable sidebar/main-chat divider — width bounds + persistence
// logic. The pure helpers live in src/renderer/sidebar-width.ts so the resize
// math can be tested without the DOM.
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  clampSidebarWidth,
  parseSidebarWidth
} from '../src/renderer/sidebar-width';

describe('clampSidebarWidth (issue #138)', () => {
  it('keeps widths inside the min/max bounds', () => {
    expect(MIN_SIDEBAR_WIDTH).toBeLessThan(DEFAULT_SIDEBAR_WIDTH);
    expect(DEFAULT_SIDEBAR_WIDTH).toBeLessThan(MAX_SIDEBAR_WIDTH);
  });

  it('clamps below the minimum', () => {
    expect(clampSidebarWidth(40)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(MIN_SIDEBAR_WIDTH - 1)).toBe(MIN_SIDEBAR_WIDTH);
  });

  it('clamps above the maximum', () => {
    expect(clampSidebarWidth(2000)).toBe(MAX_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(MAX_SIDEBAR_WIDTH + 1)).toBe(MAX_SIDEBAR_WIDTH);
  });

  it('passes in-bounds widths through unchanged', () => {
    expect(clampSidebarWidth(300)).toBe(300);
    expect(clampSidebarWidth(MIN_SIDEBAR_WIDTH)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(MAX_SIDEBAR_WIDTH)).toBe(MAX_SIDEBAR_WIDTH);
  });
});

describe('parseSidebarWidth (issue #138 — persisted value)', () => {
  it('returns the default when nothing was persisted', () => {
    expect(parseSidebarWidth(null)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(parseSidebarWidth(undefined)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it('returns the default for garbage values', () => {
    expect(parseSidebarWidth('wide')).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(parseSidebarWidth({})).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(parseSidebarWidth(NaN)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(parseSidebarWidth(Infinity)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it('accepts a plain number', () => {
    expect(parseSidebarWidth(320)).toBe(320);
  });

  it('accepts a numeric string (localStorage-style storage)', () => {
    expect(parseSidebarWidth('320')).toBe(320);
  });

  it('clamps out-of-bounds persisted values instead of applying them', () => {
    expect(parseSidebarWidth(5000)).toBe(MAX_SIDEBAR_WIDTH);
    expect(parseSidebarWidth('10')).toBe(MIN_SIDEBAR_WIDTH);
  });
});
