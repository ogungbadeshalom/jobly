// @vitest-environment jsdom
// Issue #273 — Jobs panel: score LABEL tone + fresh-sweep banner.
//
// User directive (calibration UX):
// 1. Score labels are encouraging: "Strong match" / "Good match" /
//    "Worth a look" — nothing that reads as a rejection.
// 2. Score is a sorting signal + label, NEVER a filter: every result shows,
//    including low scores.
// 3. A fresh-sweep result opens the same panel, with a "new matches" banner
//    and nothing auto-queued (the sweep never enqueues).
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { JobsModal } from '../src/renderer/JobsModal';
import { matchLabel } from '../src/renderer/JobsModal';

afterEach(() => cleanup());

const JOB = (id: string, score: number) => ({
  id,
  title: `Role ${id}`,
  company: 'Acme',
  location: 'Remote',
  url: `https://x/${id}`,
  source: 'greenhouse',
  description: 'TypeScript.',
  fit: { score, matchedKeywords: ['typescript'], reasons: [] }
});

describe('#273 matchLabel tone (never a rejection)', () => {
  it('high scores read "Strong match"', () => {
    expect(matchLabel(90)).toMatch(/strong/i);
  });
  it('mid scores read "Good match"', () => {
    expect(matchLabel(72)).toMatch(/good/i);
  });
  it('low scores read "Worth a look" — still positive', () => {
    expect(matchLabel(30)).toMatch(/worth a look/i);
    expect(matchLabel(10)).toMatch(/worth a look/i);
  });
  it('no label ever uses rejection vocabulary', () => {
    for (const s of [0, 5, 25, 45, 61, 74, 89, 100]) {
      const label = matchLabel(s);
      expect(label.toLowerCase()).not.toMatch(/poor|bad|weak|reject|no match|fail/);
    }
  });
});

describe('#273 JobsModal shows every result (score never filters)', () => {
  it('renders low-score jobs too, with their score', () => {
    render(
      <JobsModal
        open={true}
        jobs={[JOB('low', 12), JOB('high', 88)]}
        busy={false}
        queue={[]}
        onClose={() => {}}
      />
    );
    expect(screen.getByText('Role low')).toBeTruthy();
    // Score span text is "12% match · Worth a look" (score + positive label).
    expect(screen.getByText(/12% match/i)).toBeTruthy();
    expect(screen.getByText('Role high')).toBeTruthy();
  });

  it('renders positive-tone labels on rows', () => {
    render(
      <JobsModal
        open={true}
        jobs={[JOB('a', 85), JOB('b', 65), JOB('c', 20)]}
        busy={false}
        queue={[]}
        onClose={() => {}}
      />
    );
    expect(screen.getByText(/Strong match/i)).toBeTruthy();
    expect(screen.getByText(/Good match/i)).toBeTruthy();
    expect(screen.getByText(/Worth a look/i)).toBeTruthy();
  });
});

describe('#273 fresh-sweep banner (present-only)', () => {
  it('a freshSweep payload shows the "new matches" banner', () => {
    render(
      <JobsModal
        open={true}
        jobs={[JOB('n1', 77)]}
        busy={false}
        queue={[]}
        freshSweep={true}
        seenSkipped={4}
        onClose={() => {}}
      />
    );
    // Banner text is split across <strong>/<span> children — match the
    // banner container's full text instead.
    const banner = document.querySelector('.jobs-fresh-banner');
    expect(banner).toBeTruthy();
    expect(banner!.textContent).toMatch(/1 new match(es)? for your resume/i);
    expect(banner!.textContent).toMatch(/4 already shown/i);
    expect(banner!.textContent).toMatch(/nothing queued/i);
  });

  it('a regular search result shows no fresh banner', () => {
    render(
      <JobsModal
        open={true}
        jobs={[JOB('s1', 70)]}
        busy={false}
        queue={[]}
        onClose={() => {}}
      />
    );
    expect(screen.queryByText(/new matches for your resume/i)).toBeNull();
  });
});
