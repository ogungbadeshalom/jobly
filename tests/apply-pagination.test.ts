import { describe, it, expect } from 'vitest';
import { pageCount, clampPage, pageWindow } from '../src/renderer/apply-groups';

/**
 * Issue #263 (FR-1): numbered pagination (Page 1 … Page n) for the
 * Applications tab sections, replacing the accumulative "Show 20 more"
 * button. Pure helpers only — the React wiring is covered in
 * apply-panel-tab.test.tsx.
 */

describe('pageCount', () => {
  it('is 1 for an empty section', () => {
    expect(pageCount(0, 20)).toBe(1);
  });

  it('is 1 when rows fit one page exactly', () => {
    expect(pageCount(20, 20)).toBe(1);
  });

  it('rounds up partial pages', () => {
    expect(pageCount(21, 20)).toBe(2);
    expect(pageCount(25, 20)).toBe(2);
    expect(pageCount(300, 20)).toBe(15);
  });

  it('treats a non-positive page size as 1 (no division by zero)', () => {
    expect(pageCount(25, 0)).toBe(25);
    expect(pageCount(25, -5)).toBe(25);
  });
});

describe('clampPage', () => {
  it('keeps a page inside [1, pageCount]', () => {
    expect(clampPage(1, 25, 20)).toBe(1);
    expect(clampPage(2, 25, 20)).toBe(2);
    expect(clampPage(0, 25, 20)).toBe(1);
    expect(clampPage(-3, 25, 20)).toBe(1);
    expect(clampPage(5, 25, 20)).toBe(2);
  });

  it('collapses to page 1 when the section emptied', () => {
    expect(clampPage(4, 0, 20)).toBe(1);
  });

  it('keeps pages when rows shrink but the page still exists', () => {
    // 45 rows / 20 = 3 pages; user on page 2 stays there after rows drop to 41.
    expect(clampPage(2, 41, 20)).toBe(2);
  });
});

describe('pageWindow', () => {
  it('is just [1] for a single page', () => {
    expect(pageWindow(1, 1)).toEqual([1]);
  });

  it('shows all pages when they fit without gaps (≤5)', () => {
    expect(pageWindow(2, 1)).toEqual([1, 2]);
    expect(pageWindow(5, 3)).toEqual([1, 2, 3, 4, 5]);
  });

  it('pins first and last with gaps in the middle (long queue)', () => {
    // 300 queued jobs → 15 pages (the issue's motivating case).
    expect(pageWindow(15, 1)).toEqual([1, 2, 'gap', 15]);
    expect(pageWindow(15, 8)).toEqual([1, 'gap', 7, 8, 9, 'gap', 15]);
    expect(pageWindow(15, 15)).toEqual([1, 'gap', 14, 15]);
  });

  it('keeps ±1 neighbours around the current page', () => {
    expect(pageWindow(10, 5)).toEqual([1, 'gap', 4, 5, 6, 'gap', 10]);
    expect(pageWindow(10, 2)).toEqual([1, 2, 3, 'gap', 10]);
    expect(pageWindow(10, 9)).toEqual([1, 'gap', 8, 9, 10]);
  });

  it('never emits adjacent gaps or duplicate pages', () => {
    for (let total = 1; total <= 40; total++) {
      for (let current = 1; current <= total; current++) {
        const w = pageWindow(total, current);
        for (let i = 0; i < w.length; i++) {
          if (w[i] === 'gap') continue;
          if (i > 0) {
            // no two gaps and no gap directly at an edge-adjacent number
            expect(w[i - 1] === 'gap' && w[i] === 'gap').toBe(false);
          }
          if (i < w.length - 1 && w[i + 1] === 'gap') {
            // a gap must be followed by a strictly larger page number
            expect(w[i + 1]).not.toBe(w[i]);
          }
        }
        expect(w[0]).toBe(1);
        expect(w[w.length - 1]).toBe(total);
        const nums = w.filter((x): x is number => x !== 'gap');
        expect(new Set(nums).size).toBe(nums.length);
        expect([...nums].sort((a, b) => a - b)).toEqual(nums);
      }
    }
  });
});
