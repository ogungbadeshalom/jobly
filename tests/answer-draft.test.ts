import { describe, it, expect } from 'vitest';
import {
  classifyQuestion,
  isSignatureField,
  preferenceDefault,
  buildDraftPrompt,
  parseDraftReply,
  draftAnswers,
  ownerEditedDrafts,
  DraftFieldInput,
  DraftSources
} from '../src/main/answer-draft';

/**
 * Issue #506 — the answer library's miss path: when no stored answer exists,
 * the AI drafts one by question class (text / yes-no / rating / currency /
 * choice) from the stored profile facts + resume. NEVER invents a fact
 * absent from the sources; preference questions default job-seeker-favorable.
 */

const SOURCES: DraftSources = {
  profile: {
    name: 'Ogungbade Shalom',
    email: 'cand@example.com',
    phone: '+1 555 010 7788',
    location: 'Tokyo, Japan'
  },
  resumeText: 'Ogungbade Shalom — Backend Engineer. 6 years of TypeScript. Worked at Acme Corp and Glover Ltd. Fluent in English and Japanese.'
};

const field = (over: Partial<DraftFieldInput> = {}): DraftFieldInput => ({
  id: 'q1',
  question: 'What is your nationality?',
  questionClass: 'text',
  ...over
});

describe('classifyQuestion', () => {
  it('classifies yes-no questions by construction and yes/no option pairs', () => {
    expect(classifyQuestion('Are you located in the UK?')).toBe('yes-no');
    expect(classifyQuestion('Do you have a driver\u2019s license?')).toBe('yes-no');
    expect(classifyQuestion('Preferred work setup?', ['Yes', 'No'])).toBe('yes-no');
  });

  it('classifies rating questions (a stated numeric scale)', () => {
    expect(classifyQuestion('Languages you read professionally 1-10')).toBe('rating');
    expect(classifyQuestion('Rate your English level out of 10')).toBe('rating');
    // the r40 Ashby case: a rate-yourself question with no options and no
    // stated range is still a rating — as text the fact-trace would reject
    // the self-assessment
    expect(classifyQuestion('How would you rate your English Level?')).toBe('rating');
    expect(classifyQuestion('How did you hear about us?')).toBe('text');
  });

  it('classifies currency questions (salary / pay expectations)', () => {
    expect(
      classifyQuestion('What is your expected salary? (Please indicate the currency and whether monthly or annual.)')
    ).toBe('currency');
    expect(classifyQuestion('Minimum acceptable compensation')).toBe('currency');
  });

  it('classifies choice questions when the form lists options', () => {
    expect(classifyQuestion('Nationality', ['Nigerian', 'Japanese', 'Other'])).toBe('choice');
  });

  it('defaults to text', () => {
    expect(classifyQuestion('What is your nationality?')).toBe('text');
    expect(classifyQuestion('What languages do you speak?')).toBe('text');
  });
});

describe('isSignatureField', () => {
  it('refuses signature / attestation / legal-agreement labels', () => {
    expect(isSignatureField('Signature')).toBe(true);
    expect(isSignatureField('I attest that all information is true')).toBe(true);
    expect(isSignatureField('Do you agree to the terms and conditions?')).toBe(true);
    expect(isSignatureField('Non-disclosure agreement')).toBe(true);
    expect(isSignatureField('E-sign below')).toBe(true);
  });

  it('allows ordinary screening questions', () => {
    expect(isSignatureField('What is your nationality?')).toBe(false);
    expect(isSignatureField('Are you located in the UK?')).toBe(false);
  });
});

describe('preferenceDefault', () => {
  it('maps preference questions to job-seeker-favorable defaults', () => {
    expect(preferenceDefault('Are you willing to travel?')).toMatch(/^Yes/i);
    expect(preferenceDefault('Are you open to relocating?')).toMatch(/^Yes/i);
    expect(preferenceDefault('What is your preferred employment type?')).toBe('Full-time');
    expect(preferenceDefault('Do you consent to SMS communication?')).toBe('Yes');
    expect(preferenceDefault('When are you available to start?')).toMatch(/available|immediate/i);
  });

  it('returns null for non-preference questions', () => {
    expect(preferenceDefault('What is your nationality?')).toBeNull();
    expect(preferenceDefault('How would you rate your English?')).toBeNull();
  });
});

describe('buildDraftPrompt', () => {
  it('carries the no-invention rule, the class contract, the questions, and the sources', () => {
    const fields: DraftFieldInput[] = [
      field(),
      field({ id: 'q2', question: 'Are you located in the UK?', questionClass: 'yes-no' })
    ];
    const prompt = buildDraftPrompt(fields, SOURCES);
    expect(prompt).toContain('NEVER invent');
    expect(prompt).toContain('What is your nationality?');
    expect(prompt).toContain('Are you located in the UK?');
    expect(prompt).toContain('Tokyo, Japan');
    expect(prompt).toContain('Acme Corp');
    expect(prompt).toContain('[id=q1]');
    expect(prompt).toContain('[id=q2]');
    expect(prompt).toContain('decline');
  });
});

describe('parseDraftReply', () => {
  const fields: DraftFieldInput[] = [
    field(),
    field({ id: 'q2', question: 'Are you located in the UK?', questionClass: 'yes-no' }),
    field({ id: 'q3', question: 'Languages you read professionally 1-10', questionClass: 'rating' }),
    field({ id: 'q4', question: 'Nationality', questionClass: 'choice', options: ['Nigerian', 'Japanese', 'Other'] }),
    field({ id: 'q5', question: 'What is your expected salary?', questionClass: 'currency' })
  ];

  it('parses a valid batched reply into per-field drafts with evidence', () => {
    const reply = JSON.stringify([
      { id: 'q1', answer: 'Nigerian', evidence: ['resume: Ogungbade Shalom'] },
      { id: 'q2', answer: 'No', evidence: ['profile.location: Tokyo, Japan'] },
      { id: 'q3', answer: '8', evidence: ['resume: Fluent in English and Japanese'] },
      { id: 'q4', answer: 'Nigerian', evidence: ['resume: Ogungbade Shalom'] },
      { id: 'q5', answer: '12,000,000 JPY annual', evidence: [] }
    ]);
    const drafts = parseDraftReply(reply, fields, SOURCES);
    expect(drafts.map((d) => d.id)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
    expect(drafts.find((d) => d.id === 'q1')!.answer).toBe('Nigerian');
    expect(drafts.find((d) => d.id === 'q1')!.evidence).toEqual(['resume: Ogungbade Shalom']);
  });

  it('enforces the class shape: yes-no ∈ Yes/No, choice ∈ options, rating = one number', () => {
    const reply = JSON.stringify([
      { id: 'q2', answer: 'Maybe' },
      { id: 'q4', answer: 'Canadian' },
      { id: 'q3', answer: 'very high' }
    ]);
    const drafts = parseDraftReply(reply, fields, SOURCES);
    expect(drafts).toEqual([]);
  });

  it('drops invented facts from text answers (no token trace to the sources)', () => {
    const reply = JSON.stringify([{ id: 'q1', answer: 'Japanese, born in Osaka in 1995' }]);
    expect(parseDraftReply(reply, [field()], SOURCES)).toEqual([]);
  });

  it('keeps text answers whose facts trace to the sources', () => {
    const reply = JSON.stringify([{ id: 'q1', answer: 'Japanese — based in Tokyo' }]);
    const drafts = parseDraftReply(reply, [field()], SOURCES);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].answer).toBe('Japanese — based in Tokyo');
  });

  it('returns an empty list for malformed replies', () => {
    expect(parseDraftReply('not json at all', fields, SOURCES)).toEqual([]);
    expect(parseDraftReply('{"id":"q1"}', fields, SOURCES)).toEqual([]);
  });

  it('drops declined answers (empty string) instead of filling them', () => {
    const reply = JSON.stringify([{ id: 'q1', answer: '' }]);
    expect(parseDraftReply(reply, [field()], SOURCES)).toEqual([]);
  });
});

describe('draftAnswers', () => {
  const fields: DraftFieldInput[] = [field(), field({ id: 'q2', question: 'Are you located in the UK?', questionClass: 'yes-no' })];

  it('resolves with validated drafts when the LLM replies', async () => {
    const llm = async () =>
      JSON.stringify([
        { id: 'q1', answer: 'Japanese — based in Tokyo', evidence: ['profile.location'] },
        { id: 'q2', answer: 'No', evidence: ['profile.location'] }
      ]);
    const res = await draftAnswers(fields, SOURCES, llm);
    expect(res.ok).toBe(true);
    expect(res.drafts).toHaveLength(2);
  });

  it('fails soft on an LLM error — ok:false, no throw', async () => {
    const llm = async () => {
      throw new Error('gateway unreachable');
    };
    const res = await draftAnswers(fields, SOURCES, llm);
    expect(res.ok).toBe(false);
    expect(res.drafts).toEqual([]);
    expect(res.error).toContain('gateway unreachable');
  });

  it('fails soft on a malformed reply', async () => {
    const res = await draftAnswers(fields, SOURCES, async () => 'garbage');
    expect(res.ok).toBe(false);
    expect(res.drafts).toEqual([]);
  });
});

describe('ownerEditedDrafts', () => {
  const drafted = [
    { id: 'q1', label: 'What is your nationality?', value: 'Japanese — based in Tokyo' },
    { id: 'q2', label: 'Are you located in the UK?', value: 'No' }
  ];

  it('picks only the drafts the owner actually EDITED (non-empty + different)', () => {
    expect(
      ownerEditedDrafts(drafted, { q1: 'Nigerian', q2: 'No' })
    ).toEqual([{ question: 'What is your nationality?', answer: 'Nigerian' }]);
  });

  it('ignores cleared drafts and untouched ones', () => {
    expect(ownerEditedDrafts(drafted, { q1: '', q2: 'No' })).toEqual([]);
    expect(ownerEditedDrafts(drafted, {})).toEqual([]);
  });
});
