// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCoverLetterField, resolveField } from '../src/main/ats-resolver';

/**
 * Issue #185 — cover-letter fields silently skipped.
 *
 * Smallest working change (ponytail): detect cover-letter fields (file or
 * text), attach the profile cover letter when one is configured, and always
 * surface a cover-letter field that was left empty in the review payload
 * ("cover letter skipped — no content") so the user can fill it during
 * review instead of discovering it after submit.
 */

const mainSrc = readFileSync(
  join(__dirname, '..', 'src', 'main', 'apply-agent.ts'),
  'utf8'
);

describe('#185 cover-letter detection', () => {
  it('isCoverLetterField matches cover-letter labels/names', () => {
    expect(isCoverLetterField({ id: 'f1', label: 'Cover letter', nameAttr: '', ariaLabel: null, placeholder: null, type: 'file', options: [] })).toBe(true);
    expect(isCoverLetterField({ id: 'f1', label: '', nameAttr: 'cover_letter', ariaLabel: null, placeholder: null, type: 'file', options: [] })).toBe(true);
    expect(isCoverLetterField({ id: 'f1', label: 'Upload your covering letter', nameAttr: '', ariaLabel: null, placeholder: null, type: 'file', options: [] })).toBe(true);
  });

  it('does NOT match resume fields', () => {
    expect(isCoverLetterField({ id: 'f1', label: 'Resume/CV', nameAttr: 'resume', ariaLabel: null, placeholder: null, type: 'file', options: [] })).toBe(false);
    expect(isCoverLetterField({ id: 'f1', label: 'Upload your CV', nameAttr: '', ariaLabel: null, placeholder: null, type: 'file', options: [] })).toBe(false);
  });
});

describe('#185 cover-letter handling in the agent', () => {
  it('apply-agent attaches a profile cover letter to cover-letter file inputs', () => {
    expect(mainSrc).toMatch(/isCoverLetterField/);
    expect(mainSrc).toMatch(/attachResume\(page,[^)]*coverLetterPath/);
  });

  it('a cover-letter field left empty is surfaced in the review payload', () => {
    expect(mainSrc).toContain('cover letter skipped — no content');
  });

  it('ProfileData carries the optional coverLetter path', () => {
    const mappingSrc = readFileSync(
      join(__dirname, '..', 'src', 'main', 'field-mapping.ts'),
      'utf8'
    );
    expect(mappingSrc).toMatch(/coverLetterPath\?:/);
  });

  it('the skipped-cover-letter narration uses the attachCoverLetter activity op', () => {
    expect(mainSrc).toMatch(/operation:\s*'attachCoverLetter'/);
  });
});

describe('issue #185 — ats-resolver cover-letter rule', () => {
  it('resolves a cover-letter file input to the cover_letter semantic key', () => {
    const r = resolveField({
      id: 'cover_letter',
      label: 'Cover Letter',
      nameAttr: 'cover_letter',
      ariaLabel: null,
      placeholder: null,
      type: 'file',
      options: []
    });
    expect(r.key).toBe('cover_letter');
    expect(r.confidence).toBeGreaterThanOrEqual(0.7);
  });

  it('a cover-letter textarea also resolves', () => {
    const r = resolveField({
      id: 'question_cl',
      label: 'Please upload/paste a cover letter',
      nameAttr: 'question_cl',
      ariaLabel: null,
      placeholder: null,
      type: 'textarea',
      options: []
    });
    expect(r.key).toBe('cover_letter');
  });

  it('plain resume fields do not resolve to cover_letter', () => {
    const r = resolveField({
      id: 'resume',
      label: 'Resume/CV',
      nameAttr: 'resume',
      ariaLabel: null,
      placeholder: null,
      type: 'file',
      options: []
    });
    expect(r.key).not.toBe('cover_letter');
  });
});
