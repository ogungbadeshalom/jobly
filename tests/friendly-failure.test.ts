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

  it('gives unknown errors a class-aware friendly line, not the raw string', () => {
    const raw = 'TypeError: Cannot read properties of undefined (reading "querySelector") at HTMLElement';
    const out = friendlyFailure(raw);
    // Names the situation + the safe state — never a hollow "retry or skip".
    expect(out).not.toBe('Something went wrong filling this application — retry, or skip it for now.');
    expect(out).toMatch(/this application/i);
    expect(out).toMatch(/queue|page|didn't complete|timed out|changed|retry|manual/i);
    expect(out).toMatch(/retry|manual/i); // always an actionable path
    // no internal leakage
    expect(out).not.toContain('TypeError');
    expect(out).not.toContain('querySelector');
  });

  it('maps a taxonomizable-but-previously-generic antifbot error to a specific cause', () => {
    // "access denied 403" is BLOCKED_ANTIBOT in the taxonomy but fell through
    // the old friendlyFailure rules to the hollow generic.
    const out = friendlyFailure('403 Forbidden — access denied by Cloudflare anti-bot');
    expect(out).toMatch(/block|anti-bot|security challenge|apply manually/i);
    expect(out).not.toMatch(/^Something went wrong/);
    expect(out).toContain('manual');
  });

  it('maps a login-wall session error to a specific cause', () => {
    const out = friendlyFailure('login required — sign in to continue');
    expect(out).toMatch(/sign ?in|log ?in|account/i);
    expect(out).not.toMatch(/^Something went wrong/);
  });

  it('leaves already-friendly copy untouched', () => {
    expect(friendlyFailure('interrupted — retry')).toBe('interrupted — retry');
    expect(friendlyFailure('no resume/profile uploaded')).toBe('no resume/profile uploaded');
  });

  it('handles empty/blank input with the situation-naming copy, not the hollow generic', () => {
    const out = friendlyFailure('');
    expect(out).toMatch(/this application/i);
    expect(out).toMatch(/retry|manual/i);
    expect(out).not.toBe('Something went wrong filling this application — retry, or skip it for now.');
  });
});
