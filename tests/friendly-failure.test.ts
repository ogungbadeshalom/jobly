// Issue #112 defect 5: raw internal error strings (Playwright stack-ish
// messages) leaked into user-facing failure states. Known failure classes
// must map to friendly copy; raw detail goes to the log only.
import { describe, it, expect } from 'vitest';
import { friendlyFailure } from '../src/main/friendly-failure';

describe('friendlyFailure maps raw internal errors to user-facing copy', () => {
  it.each([
    [
      'TimeoutError: page.goto: Timeout 30000ms exceeded\n    at C:\\app\\apply-agent.ts:123',
      'This application page took too long to load — try again or skip it.'
    ],
    [
      'playwright-core: Target closed',
      'The application window closed unexpectedly — retry to continue.'
    ],
    [
      'net::ERR_CONNECTION_REFUSED at https://ats.example',
      "Couldn't reach this application page — check your connection and retry."
    ],
    [
      'job url must be an http(s) URL, got: javascript:alert(1)',
      'This job link looks broken — skip it and try the next one.'
    ],
    [
      'no form found on page',
      "This application page didn't load a form — try again or skip."
    ]
  ])('maps %j to friendly copy', (raw, friendly) => {
    const out = friendlyFailure(raw);
    expect(out).toBe(friendly);
    // no internal leakage in the mapped copy
    expect(out.toLowerCase()).not.toContain('playwright');
    expect(out).not.toContain('.ts:');
    expect(out).not.toContain('at C:');
  });

  it('gives unknown errors a generic friendly line, not the raw string', () => {
    const raw = 'TypeError: Cannot read properties of undefined (reading "querySelector") at HTMLElement';
    const out = friendlyFailure(raw);
    expect(out).toBe('Something went wrong filling this application — retry, or skip it for now.');
    expect(out).not.toContain('TypeError');
  });

  it('leaves already-friendly copy untouched', () => {
    expect(friendlyFailure('interrupted — retry')).toBe('interrupted — retry');
    expect(friendlyFailure('no resume/profile uploaded')).toBe('no resume/profile uploaded');
  });

  it('handles empty/blank input', () => {
    expect(friendlyFailure('')).toBe('Something went wrong filling this application — retry, or skip it for now.');
  });
});
