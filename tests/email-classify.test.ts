import { describe, it, expect } from 'vitest';
import {
  buildClassifyPrompt,
  parseClassification,
  EMAIL_CATEGORIES,
  classifyEmail
} from '../src/main/email-classify';

describe('email classification', () => {
  it('exposes the six categories from the spec', () => {
    expect(EMAIL_CATEGORIES).toEqual([
      'interview_invite',
      'recruiter_reply',
      'application_confirmation',
      'rejection',
      'offer',
      'other'
    ]);
  });

  it('builds a prompt naming every category and constraining output to one label', () => {
    const prompt = buildClassifyPrompt({
      subject: 'Interview invitation',
      from: 'hr@example.com',
      date: '2026-12-12T10:00:00Z',
      body: 'Can you do a call Tuesday?'
    });
    for (const cat of EMAIL_CATEGORIES) expect(prompt).toContain(cat);
    expect(prompt).toContain('Interview invitation');
    expect(prompt).toContain('hr@example.com');
  });

  it('parses a bare label', () => {
    expect(parseClassification('interview_invite')).toBe('interview_invite');
  });

  it('parses a label embedded in prose', () => {
    expect(parseClassification('The email is: rejection\nbecause...')).toBe('rejection');
  });

  it('falls back to "other" on unparseable output', () => {
    expect(parseClassification('hello world ???')).toBe('other');
    expect(parseClassification('')).toBe('other');
  });

  it('falls back to "other" for empty input', () => {
    expect(parseClassification('   ')).toBe('other');
  });

  it('classifyEmail parses the LLM reply', async () => {
    const result = await classifyEmail(
      { subject: 'Re: Application', from: 'r@x.com', date: '', body: 'we liked you' },
      async () => 'recruiter_reply'
    );
    expect(result).toBe('recruiter_reply');
  });

  it('classifyEmail returns "other" when the LLM fails (never throws)', async () => {
    const result = await classifyEmail(
      { subject: 's', from: 'f', date: '', body: 'b' },
      async () => { throw new Error('gateway down'); }
    );
    expect(result).toBe('other');
  });
});
