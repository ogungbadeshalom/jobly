// Issue #273 — fresh-match sweep + seen-store (pure logic).
//
// Contract:
// - A sweep fetches recent jobs (scored against the resume), diffs them
//   against ids seen in previous sweeps, and returns only NEW jobs.
// - The seen-store is a pure module over a plain object/array store — main
//   wires persistence (userData json), logic stays testable.
// - PRESENTATION ONLY: the sweep result never enqueues anything. It carries
//   fit scores for triage; queueing stays the user's explicit act.
import { describe, it, expect } from 'vitest';
import { splitNewAndSeen } from '../src/main/fresh-matches';

const JOB = (id: string, title: string) => ({
  id,
  title,
  company: 'Acme',
  location: 'Remote',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  description: 'TypeScript services.',
  fit: { score: 72, matchedKeywords: ['typescript'], reasons: [] }
});

describe('#273 fresh-match sweep — splitNewAndSeen', () => {
  it('returns only jobs whose id was never seen', () => {
    const jobs = [JOB('a', 'New one'), JOB('b', 'Seen one')];
    const { fresh, seen } = splitNewAndSeen(jobs, ['b']);
    expect(fresh.map((j) => j.id)).toEqual(['a']);
    expect(seen.map((j) => j.id)).toEqual(['b']);
  });

  it('empty seen-set → everything is fresh (first sweep)', () => {
    const jobs = [JOB('a', 'One'), JOB('b', 'Two')];
    const { fresh } = splitNewAndSeen(jobs, []);
    expect(fresh).toHaveLength(2);
  });

  it('keeps input order (fresh pool arrives newest-first)', () => {
    const jobs = [JOB('a', 'One'), JOB('b', 'Two'), JOB('c', 'Three')];
    const { fresh } = splitNewAndSeen(jobs, ['b', 'c']);
    expect(fresh.map((j) => j.id)).toEqual(['a']);
  });

  it('handles a non-array jobs input defensively', () => {
    const { fresh, seen } = splitNewAndSeen(null as never, ['a']);
    expect(fresh).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe('#273 fresh-match sweep — seen-store logic', () => {
  it('addToSeen unions new ids with a cap on total stored ids', () => {
    const prev = ['a', 'b'];
    const next = addToSeen(prev, ['b', 'c'], { maxSeen: 3 });
    expect(next).toEqual(['a', 'b', 'c']);
  });

  it('cap keeps the MOST RECENT ids (new ids win over oldest)', () => {
    const prev = ['a', 'b', 'c'];
    const next = addToSeen(prev, ['d'], { maxSeen: 3 });
    expect(next).toEqual(['b', 'c', 'd']);
    expect(next).not.toContain('a');
  });

  it('dedupes within a single batch too', () => {
    const next = addToSeen([], ['x', 'x', 'y'], { maxSeen: 10 });
    expect(next).toEqual(['x', 'y']);
  });
});

import { addToSeen } from '../src/main/fresh-matches';
