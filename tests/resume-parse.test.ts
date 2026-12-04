import { describe, it, expect } from 'vitest';
import {
  deriveProfile,
  extractTitle,
  extractSkills,
  extractSummary
} from '../src/main/resume-parse';

const SAMPLE = `Shalom Ogungbade
shalom@example.com | Lagos, Nigeria

SUMMARY
Software engineer with 5 years building TypeScript services.

SKILLS
TypeScript, Node.js, PostgreSQL, React, Docker, Kubernetes

EXPERIENCE
Senior Software Engineer - Acme Corp
Built backend services with Node.js and PostgreSQL.

EDUCATION
BSc Computer Science
`;

describe('deriveProfile', () => {
  it('extracts the title from a summary-adjacent or first line', () => {
    const p = deriveProfile(SAMPLE);
    expect(p.title).toMatch(/software engineer/i);
  });

  it('falls back to the first line for an unstructured resume', () => {
    const p = deriveProfile('Jane Doe\njane@example.com\nSome free text about work.');
    expect(p.title.length).toBeGreaterThan(0);
  });

  it('extracts skills via section header + keyword list', () => {
    const p = deriveProfile(SAMPLE);
    for (const s of ['typescript', 'node.js', 'postgresql', 'react', 'docker']) {
      expect(p.skills).toContain(s);
    }
    expect(p.skills).not.toContain('marketing');
  });

  it('finds skills anywhere when no SKILLS section exists', () => {
    const p = deriveProfile('Worked with Python and AWS for years.');
    expect(p.skills).toContain('python');
    expect(p.skills).toContain('aws');
  });

  it('extracts the summary text under the SUMMARY header', () => {
    const p = deriveProfile(SAMPLE);
    expect(p.summary).toContain('5 years building TypeScript services');
  });

  it('returns empty summary when no header exists', () => {
    expect(extractSummary('just text, no headers')).toBe('');
  });

  it('normalizes whitespace and keeps text', () => {
    const p = deriveProfile('Hello   world\r\n\r\n\r\nsecond');
    expect(p.text).toBe('Hello world\n\nsecond');
  });

  it('handles empty input without crashing', () => {
    const p = deriveProfile('');
    expect(p.title).toBe('');
    expect(p.skills).toEqual([]);
    expect(p.summary).toBe('');
  });
});

describe('extractTitle edge cases', () => {
  it('prefers a role line containing an occupation word', () => {
    expect(extractTitle('Random header\nData Analyst at Big Co')).toMatch(/data analyst/i);
  });
});

describe('extractSkills determinism', () => {
  it('returns lowercase canonical keywords in list order', () => {
    const skills = extractSkills('I know REACT and Typescript and C++.');
    expect(skills).toEqual(['typescript', 'c++', 'react']);
  });
});
