/**
 * Error-handling audit — renderer operation-error fallbacks (#528/quality program).
 *
 * The renderer action handlers did `(err as Error).message || '<generic>'` where the
 * generic was a hollow "Submit failed" / "Couldn't cancel — try again" /
 * "Couldn't stop the run — try again" / "Could not wipe — try again". These only fire
 * when the IPC error carries no `.message`, but when they do the user gets a bare
 * retry. This policy returns the specific message when present and a NAMED,
 * action-appropriate line otherwise — never a bare retry.
 */
import { describe, it, expect } from 'vitest';
import { submitFailureText, WIPE_FAILED_FALLBACK } from '../src/renderer/submit-error';

describe('submitFailureText — specific message wins, named default otherwise', () => {
  it('passes through a specific error message when present', () => {
    expect(submitFailureText('submit', new Error('the form had a required empty field'))).toBe(
      'the form had a required empty field'
    );
  });

  it('gives a NAMED submit fallback (not a bare retry) when the message is absent', () => {
    const t = submitFailureText('submit', new Error());
    expect(t).toMatch(/submit/i);
    expect(t).toMatch(/couldn't|fail/i);
    expect(t).toMatch(/retry|unchanged|browser/i);
  });

  it('gives a NAMED cancel fallback', () => {
    const t = submitFailureText('cancel', new Error());
    expect(t).toMatch(/cancel/i);
    expect(t).toMatch(/retry|again|unchanged|queue|review/);
  });

  it('gives a NAMED stop fallback', () => {
    const t = submitFailureText('stop', new Error());
    expect(t).toMatch(/stop/i);
    expect(t).toMatch(/button|retry|again|unchanged|run progress/);
  });

  it('exports a NAMED wipe fallback (not a bare retry)', () => {
    expect(WIPE_FAILED_FALLBACK).toMatch(/wipe/i);
    expect(WIPE_FAILED_FALLBACK).toMatch(/retry|again|unchanged|nothing was deleted/);
    expect(WIPE_FAILED_FALLBACK).not.toBe('Could not wipe — try again');
  });

  it('passes through a non-Error rejection that carries its own text', () => {
    const t = submitFailureText('cancel', 'the row is no longer in review');
    expect(t).toBe('the row is no longer in review');
  });
});