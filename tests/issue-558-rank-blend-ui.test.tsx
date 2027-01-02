// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import {
  blendKey,
  serverScoreOf,
  localScoreOf,
  compareByBlend,
  byServerFallback,
  anyServerScore,
  BLEND_LOCAL_WEIGHT,
  BLEND_SERVER_WEIGHT
} from '../src/jobpond/rank-blend.js';
import { JobsModal } from '../src/renderer/JobsModal';

/**
 * Issue #558 §2 — the blend's unit contract + the "no-score rows" UI
 * surfacing (never silently present unranked results as ranked).
 */

afterEach(() => cleanup());

describe('#558 rank-blend unit contract', () => {
  it('weights are the owner-suggested 0.6/0.4', () => {
    expect(BLEND_LOCAL_WEIGHT).toBe(0.6);
    expect(BLEND_SERVER_WEIGHT).toBe(0.4);
  });

  it('blendKey: both exist → 0.6*(local/100) + 0.4*server', () => {
    expect(blendKey(70, 0.8)).toBeCloseTo(0.6 * 0.7 + 0.4 * 0.8, 12);
    expect(blendKey(80, 0.1)).toBeCloseTo(0.52, 12);
  });

  it('blendKey: one-sided rows rank by their own weighted contribution', () => {
    expect(blendKey(80, null)).toBeCloseTo(0.6 * 0.8, 12);
    expect(blendKey(null, 0.9)).toBeCloseTo(0.4 * 0.9, 12);
    expect(blendKey(null, 1.0)).toBeCloseTo(0.4, 12);
    expect(blendKey(null, null)).toBe(0);
  });

  it('blendKey clamps a local score outside 0-100', () => {
    expect(blendKey(180, null)).toBeCloseTo(0.6, 12);
    expect(blendKey(-20, null)).toBe(0);
  });

  it('serverScoreOf reads every server-score shape; localScoreOf never does', () => {
    expect(serverScoreOf({ fit_score: 0.4, ce_fit_score: 0.9 })).toBe(0.4); // fit_score primary
    expect(serverScoreOf({ ce_fit_score: 0.9 })).toBe(0.9);
    expect(serverScoreOf({ ceFitScore: 0.7 })).toBe(0.7); // queue-row shape
    expect(serverScoreOf({ fitScore: 87 })).toBeNull(); // fitScore is LOCAL, never server
    expect(serverScoreOf({ fit_score: 'high' })).toBeNull();
    expect(serverScoreOf(null)).toBeNull();

    expect(localScoreOf({ fit: { score: 87 } })).toBe(87);
    expect(localScoreOf({ fitScore: 87 })).toBe(87); // queue-row shape
    expect(localScoreOf({ fit_score: 0.9 })).toBeNull(); // server score, never local
  });

  it('compareByBlend: blend desc; equal-local ties → the server score wins', () => {
    const a = { fit: { score: 80 }, fit_score: 0.1 };
    const b = { fit: { score: 50 }, fit_score: 0.9 };
    expect(compareByBlend(b, a)).toBeLessThan(0);
    expect(compareByBlend(a, b)).toBeGreaterThan(0);

    // equal local (70), different server → the 0.9 row first
    const weak = { fit: { score: 70 }, fit_score: 0.1 };
    const strong = { fit: { score: 70 }, fit_score: 0.9 };
    expect(compareByBlend(strong, weak)).toBeLessThan(0);
  });

  it('compareByBlend: neither score → 0 (stable arrival)', () => {
    expect(compareByBlend({}, {})).toBe(0);
    expect(compareByBlend({ fit: { score: null } }, { fitScore: null })).toBe(0);
  });

  it('byServerFallback: server desc, scored before unscored, unscored keep arrival', () => {
    const rows = [
      { id: 'n1', fit_score: null },
      { id: 'mid', fit_score: 0.5 },
      { id: 'n2', ce_fit_score: null },
      { id: 'top', fit_score: 0.9 }
    ];
    expect([...rows].sort(byServerFallback).map((j) => j.id)).toEqual(['top', 'mid', 'n1', 'n2']);
  });

  it('anyServerScore: true when any row carries a server score, false for an unscored feed', () => {
    expect(anyServerScore([{ fit_score: null }, { ce_fit_score: 0.5 }])).toBe(true);
    expect(anyServerScore([{ fit: { score: 80 } }, { ceFitScore: null }])).toBe(false);
    expect(anyServerScore([])).toBe(false);
    expect(anyServerScore(null)).toBe(false);
  });
});

// ── The JobsModal ranking notice ──────────────────────────────────────────

const SCORED_JOBS = [
  {
    id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    location: 'Remote',
    url: 'https://x/j1',
    source: 'greenhouse',
    description: 'TypeScript services.',
    fit: { score: 80, matchedKeywords: ['typescript'], reasons: [] }
  }
];

const UNSCORED_JOBS = [
  {
    id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    location: 'Remote',
    url: 'https://x/j1',
    source: 'greenhouse',
    description: 'TypeScript services.',
    fit: null
  }
];

describe('#558 JobsModal: the no-score ranking notice', () => {
  it('a feed with NO server scores says the ranking is LOCAL when a resume scored the rows', () => {
    render(
      <JobsModal open={true} jobs={SCORED_JOBS} busy={false} onClose={() => {}} queue={[]} serverScored={false} />
    );
    expect(screen.getByTestId('jobs-ranking-notice')).toBeTruthy();
    expect(screen.getByTestId('jobs-ranking-notice').textContent).toMatch(/ranked locally/i);
    expect(screen.getByTestId('jobs-ranking-notice').textContent).toMatch(/your resume fit/i);
  });

  it('a feed with NO server scores and NO local fit says UNRANKED — feed order', () => {
    render(
      <JobsModal open={true} jobs={UNSCORED_JOBS} busy={false} onClose={() => {}} queue={[]} serverScored={false} />
    );
    expect(screen.getByTestId('jobs-ranking-notice').textContent).toMatch(/unranked/i);
    expect(screen.getByTestId('jobs-ranking-notice').textContent).toMatch(/feed order/i);
  });

  it('a scored feed (or a legacy payload without the flag) shows no notice', () => {
    const scored = render(
      <JobsModal open={true} jobs={SCORED_JOBS} busy={false} onClose={() => {}} queue={[]} serverScored={true} />
    );
    expect(scored.queryByTestId('jobs-ranking-notice')).toBeNull();
    cleanup();
    const legacy = render(
      <JobsModal open={true} jobs={SCORED_JOBS} busy={false} onClose={() => {}} queue={[]} />
    );
    expect(legacy.queryByTestId('jobs-ranking-notice')).toBeNull();
  });

  it('the notice coexists with the stale badge (orthogonal facts)', () => {
    render(
      <JobsModal
        open={true}
        jobs={SCORED_JOBS}
        busy={false}
        onClose={() => {}}
        queue={[]}
        serverScored={false}
        stale={true}
        cachedAgeS={900}
      />
    );
    expect(screen.getByText(/Stale feed/)).toBeTruthy();
    expect(screen.getByTestId('jobs-ranking-notice')).toBeTruthy();
  });
});
