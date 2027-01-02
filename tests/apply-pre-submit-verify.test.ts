import { describe, it, expect } from 'vitest';
import { preSubmitVerify } from '../src/main/driver';

/**
 * Issue #558 §3 (PR-3) — PRE-SUBMIT VERIFY.
 * "Before submit: verify the uploaded resume is the right file and the
 * form's job title matches the row's title (mismatch → skip as
 * `form_mismatch`)."
 *
 * A pure decision: given the form's captured page title, the row's expected
 * job title, and the resume file facts, return ok or a `form_mismatch`/resume
 * failure. The submit path skips (never clicks) when not ok.
 */

describe('PR-3 — pre-submit verify', () => {
  it('ok when the form title carries the row job title and the resume file exists', () => {
    const r = preSubmitVerify({
      formTitle: 'Apply for Senior Software Engineer at Acme | Careers',
      rowTitle: 'Senior Software Engineer',
      resumePath: '/data/resumes/sh..om.pdf',
      resumeExists: true
    });
    expect(r.ok).toBe(true);
  });

  it('form_mismatch when the form title points at a different job', () => {
    const r = preSubmitVerify({
      formTitle: 'Apply for Barista at Coffee Co | Careers',
      rowTitle: 'Senior Software Engineer',
      resumePath: '/data/resumes/cv.pdf',
      resumeExists: true
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('form_mismatch');
  });

  it('resume mismatch when the configured resume file is missing', () => {
    const r = preSubmitVerify({
      formTitle: 'Apply for Senior Software Engineer at Acme',
      rowTitle: 'Senior Software Engineer',
      resumePath: '/data/resumes/sh..om.pdf',
      resumeExists: false
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/resume/i);
  });

  it('ok when the form title is generic/unknown — never a false form_mismatch', () => {
    const r = preSubmitVerify({
      formTitle: '',
      rowTitle: 'Senior Software Engineer',
      resumePath: '/data/resumes/cv.pdf',
      resumeExists: true
    });
    expect(r.ok).toBe(true);
  });
});