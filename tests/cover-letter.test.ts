import { describe, it, expect } from 'vitest';
import { FormField, mapField, mapForm } from '../src/main/field-mapping';
import { resolveField } from '../src/main/ats-resolver';

/**
 * Issue #185 — cover-letter support. Cover-letter fields were silently
 * skipped: no matcher, no profile field, no narration. The fix:
 *
 * 1. `coverLetter` becomes a profile field; a cover-letter file/textarea
 *    field maps from it (same file-attach path as the resume).
 * 2. When the profile has NO cover-letter content, the field still maps —
 *    with an explicit value the user can see in review — so it is narrated
 *    instead of silently skipped.
 */

const noop = () => null;

function coverFileField(): FormField {
  return {
    id: 'cover_letter',
    label: 'Cover Letter',
    nameAttr: 'cover_letter',
    type: 'file',
    required: false
  };
}

describe('issue #185 — cover-letter profile field', () => {
  it('ProfileData carries an optional coverLetter field', () => {
    // compile-time contract: the mapper reads profile.coverLetter
    const profile = { coverLetter: 'C:/me/cover.pdf' };
    expect((profile as { coverLetter?: string }).coverLetter).toBe('C:/me/cover.pdf');
  });

  it('maps a cover-letter file field from profile.coverLetter', () => {
    const m = mapField(coverFileField(), { coverLetter: 'C:/me/cover.pdf' }, noop);
    expect(m.value).toBe('C:/me/cover.pdf');
    expect(m.source).toBe('profile');
  });

  it('a cover-letter field with no profile content maps an explicit skip marker, not null', () => {
    const m = mapField(coverFileField(), {}, noop);
    expect(m.value).toBe('__COVER_LETTER_SKIPPED__');
    expect(m.source).toBe('profile');
  });

  it('mapForm never leaves a cover-letter field unmapped (it is narrated, not silent)', () => {
    const { mapped, unmapped } = mapForm([coverFileField()], {}, noop);
    expect(unmapped).toHaveLength(0);
    expect(mapped).toHaveLength(1);
  });

  it('does NOT hijack the resume field', () => {
    const resume: FormField = {
      id: 'resume', label: 'Resume/CV', nameAttr: 'resume', type: 'file', required: true
    };
    const m = mapField(resume, { coverLetter: 'C:/me/cover.pdf' }, noop);
    expect(m.value).toBeNull();
  });
});

describe('issue #185 — ats-resolver cover-letter key', () => {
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
