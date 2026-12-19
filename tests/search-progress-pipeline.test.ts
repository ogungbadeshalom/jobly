// Issue #112 defect 1: staged search progress — the narration lines shown in
// chat while the search runs. Silence for minutes is the defect; even coarse
// ("checking adp… 30 jobs") beats nothing.
import { describe, it, expect } from 'vitest';
import { progressNarration, searchStatusLines } from '../src/main/search-progress';

describe('progressNarration', () => {
  it('names the source being checked and the count so far', () => {
    expect(progressNarration('stapply:adp', 30)).toBe('checking adp… 30 jobs so far');
  });

  it('shortens stapply: prefixes for readability', () => {
    expect(progressNarration('stapply:workday', 0)).toBe('checking workday… 0 jobs so far');
  });

  it('has a line for the unfiltered fetch', () => {
    expect(progressNarration(null, 12)).toBe('checking job feeds… 12 jobs so far');
  });
});

describe('searchStatusLines', () => {
  it('produces a line per source from progress events', () => {
    const lines = searchStatusLines([
      ['greenhouse:anthropic', 12],
      ['stapply:adp', 30]
    ]);
    expect(lines).toEqual([
      'checking anthropic… 12 jobs so far',
      'checking adp… 30 jobs so far'
    ]);
  });
});
