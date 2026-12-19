import { describe, it, expect } from 'vitest';
import {
  FormField,
  unansweredRequiredFields,
  formatUnansweredRequired
} from '../src/main/field-mapping';
import { ReviewPayload } from '../src/main/apply-queue';

/**
 * Issue #187 — unanswered required fields surfaced before review.
 *
 * The agent fills what it can and pauses; required questions it had no
 * answer for sat invisible in `unmapped`. The fix: aggregate the REQUIRED
 * misses into a dedicated `unansweredRequired` list on the review payload,
 * with a user-facing count line the run modal/review can show.
 */

function field(partial: Partial<FormField> & { id: string }): FormField {
  return {
    label: partial.id,
    nameAttr: '',
    type: 'text',
    required: false,
    ...partial
  } as FormField;
}

describe('issue #187 — unansweredRequiredFields (pure aggregation)', () => {
  it('returns only required fields', () => {
    const fields = [
      field({ id: 'q_uk', label: 'Are you located in the UK?', required: true }),
      field({ id: 'q_optional', label: 'Anything else?', required: false })
    ];
    expect(unansweredRequiredFields(fields)).toEqual(['Are you located in the UK?']);
  });

  it('labels come from greenhouseLabel-style text, falling back to id-derived text', () => {
    const fields = [
      field({ id: 'question_123', label: '', nameAttr: '', required: true })
    ];
    // greenhouseLabel's id fallback de-camelCases/separators→spaces.
    expect(unansweredRequiredFields(fields)).toEqual(['question 123']);
  });

  it('empty list when everything required was answered', () => {
    const fields = [
      field({ id: 'q_uk', label: 'Are you located in the UK?', required: true })
    ];
    // answered = mapped: pass the mapped ids
    expect(unansweredRequiredFields(fields, new Set(['q_uk']))).toEqual([]);
  });

  it('skips already-mapped required fields', () => {
    const fields = [
      field({ id: 'q_uk', label: 'Are you located in the UK?', required: true }),
      field({ id: 'email', label: 'Email', required: true })
    ];
    expect(
      unansweredRequiredFields(fields, new Set(['email']))
    ).toEqual(['Are you located in the UK?']);
  });
});

describe('issue #187 — formatUnansweredRequired (user-facing line)', () => {
  it('formats count + labels with a * marker', () => {
    expect(
      formatUnansweredRequired([
        'Are you located in the UK?',
        "What's your current country of residence?"
      ])
    ).toBe(
      '2 required fields unanswered: Are you located in the UK?*, ' +
        "What's your current country of residence?*"
    );
  });

  it('one field reads naturally', () => {
    expect(formatUnansweredRequired(['Are you located in the UK?'])).toBe(
      '1 required field unanswered: Are you located in the UK?*'
    );
  });

  it('empty list → empty string', () => {
    expect(formatUnansweredRequired([])).toBe('');
  });
});

describe('issue #187 — ReviewPayload carries the list', () => {
  it('unansweredRequired is an optional payload field', () => {
    const payload: ReviewPayload = {
      jobId: 'j1',
      fields: [],
      unmapped: [],
      screenshot: null,
      unansweredRequired: ['Are you located in the UK?']
    };
    expect(payload.unansweredRequired).toEqual(['Are you located in the UK?']);
  });
});
