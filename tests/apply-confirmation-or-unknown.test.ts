import { describe, it, expect } from 'vitest';
import { submitEvidenceVerdict, type PostSubmitEvidence } from '../src/main/driver';

/**
 * Issue #558 §3 (PR-1) — CONFIRMATION OR UNKNOWN.
 *
 * "No submission counts as 'applied' without captured confirmation
 * (confirmation text or screenshot). If submit went out but nothing
 * confirmable came back → status=unknown, never 'applied'. Never fabricate."
 *
 * The post-submit evidence must carry a CAPTURED confirmation (confirmation
 * text / screenshot) before a row may be `submitted`. A bare navigation away
 * from the form (URL changed) with no confirmation text is NOT evidence of
 * acceptance — it is `unknown`. Extends #505's POST capture (a captured
 * submit POST rides beside the DOM verdict, but a POST alone never confirms).
 */

const SAME_PAGE_GONE: PostSubmitEvidence = {
  url: 'https://ats.example/j1/apply',
  formPresent: false,
  success: false,
  errors: []
};

describe('PR-1 — confirmation-or-unknown verdict', () => {
  it('a bare navigation to a new URL with no confirmation text → UNKNOWN, not submitted', () => {
    const v = submitEvidenceVerdict(
      'https://ats.example/j1/apply',
      {
        url: 'https://ats.example/jobs', // navigated to a jobs listing
        formPresent: false,
        success: false,
        errors: []
      }
    );
    expect(v.kind).toBe('unknown'); // never 'applied' without captured confirmation
    expect(v.reason).toMatch(/confirmation/i);
  });

  it('confirmation text on a navigated page → submitted', () => {
    const v = submitEvidenceVerdict('https://ats.example/j1/apply', {
      url: 'https://ats.example/j1/confirmation-thank-you',
      formPresent: false,
      success: true, // captured confirmation text
      errors: []
    });
    expect(v.kind).toBe('submitted');
  });

  it('the SAME submitting URL with the form gone and no validation errors → submitted', () => {
    const v = submitEvidenceVerdict('https://ats.example/j1/apply', SAME_PAGE_GONE);
    expect(v.kind).toBe('submitted');
  });

  it('submit POST captured but no DOM confirmation on the SAME page → stays unknown', () => {
    const v = submitEvidenceVerdict('https://ats.example/j1/apply', {
      url: 'https://ats.example/j1/apply', // did not navigate
      formPresent: true, // form still up
      success: false,
      errors: []
    });
    expect(v.kind).toBe('unknown');
  });

  it('never fabricates: no evidence at all → unknown', () => {
    expect(submitEvidenceVerdict('https://ats.example/j1/apply', null).kind).toBe('unknown');
  });
});