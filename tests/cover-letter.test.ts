// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCoverLetterField } from '../src/main/ats-resolver';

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
});
