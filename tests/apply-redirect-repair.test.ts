import { describe, it, expect } from 'vitest';
import { boardApplyRebuild, isBoardBounce } from '../src/main/apply-hop';

/**
 * Issue #558 §3 (PR-5) — REDIRECT REPAIR.
 * "If the apply URL bounces off the ATS host with no form, attempt ONE rebuild
 * via the public board APIs (SmartRecruiters, Greenhouse, Lever, Ashby
 * posting-api → forms.ashbyhq.com direct), then retry; only then fail as
 * `redirect_bounce`."
 *
 * Pure URL-derivation: given a job URL + source, rebuild the canonical
 * application-form URL on the board host (undo a bounce) — Ashby's posting-api
 * -> forms.ashbyhq.com, Greenhouse/Lever/SmartRecruiters -> the same board
 * host. isBoardBounce flags a redirect that left the board host.
 */

describe('PR-5 — board apply rebuild (public API conventions)', () => {
  it('Ashby jobs -> forms.ashbyhq.com direct (the posting-api form host)', () => {
    expect(
      boardApplyRebuild({ source: 'ashby', url: 'https://jobs.ashbyhq.com/joko/42/application' })
    ).toBe('https://forms.ashbyhq.com/joko/42');
  });

  it('Greenhouse boards -> the canonical board job URL (same form host)', () => {
    expect(
      boardApplyRebuild({ source: 'greenhouse', url: 'https://boards.greenhouse.io/joko/jobs/123456' })
    ).toBe('https://boards.greenhouse.io/joko/jobs/123456');
  });

  it('Lever jobs -> the same lever host', () => {
    expect(
      boardApplyRebuild({ source: 'lever', url: 'https://jobs.lever.co/joko/abc123' })
    ).toBe('https://jobs.lever.co/joko/abc123');
  });

  it('SmartRecruiters -> the same jobs host', () => {
    expect(
      boardApplyRebuild({ source: 'smartrecruiters', url: 'https://jobs.smartrecruiters.com/Joko/42' })
    ).toBe('https://jobs.smartrecruiters.com/Joko/42');
  });

  it('a non-board source has no rebuildable form URL', () => {
    expect(boardApplyRebuild({ source: 'workday', url: 'https://wd12.myworkdayjobs.com/job/1' })).toBeNull();
  });

  it('isBoardBounce: a redirect that left the board host is a bounce', () => {
    expect(
      isBoardBounce('https://boards.greenhouse.io/joko/jobs/1', 'https://blog.example.com/welcome')
    ).toBe(true);
    expect(
      isBoardBounce('https://boards.greenhouse.io/joko/jobs/1', 'https://boards.greenhouse.io/joko/jobs/1')
    ).toBe(false);
  });
});