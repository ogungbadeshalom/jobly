import { describe, it, expect } from 'vitest';
import {
  tailorResume,
  validateNoInvention,
  parseTailoredReply,
  buildTailorPrompt,
  factTokens,
  type TailorInput
} from '../src/main/resume-tailor';
import { buildDocx } from '../src/main/resume-docx';
import { inflateRawSync } from 'node:zlib';

/**
 * r42 — per-application resume tailoring. THE HARD CONSTRAINT under test:
 * NEVER invent experience, credentials, employers, dates, or skills — only
 * reorder, emphasize, and rephrase what exists in the real resume. Every
 * tailored claim must trace to the base resume (the validator, not the
 * prompt, is the enforcement). Any failure → the fallback (the original
 * resume attaches; the review gate notes it).
 */

const BASE: TailorInput = {
  title: 'Senior Backend Engineer',
  skills: ['Node.js', 'PostgreSQL', 'TypeScript', 'AWS'],
  summary: 'Backend engineer with 6 years building payments infrastructure.',
  text: [
    'Senior Backend Engineer — PayFlow Inc — 2020-2026',
    'Built the payments ledger processing 2M transactions/day on Node.js and PostgreSQL.',
    'Led the migration to TypeScript across 14 services on AWS.',
    'Reduced p99 latency by 40%.'
  ].join('\n'),
  contactLine: 'Ada Lovelace · ada@example.com',
  jobDescription: 'We are hiring a Senior Backend Engineer. Strong Node.js and PostgreSQL required. You will build payment systems and own reliability.',
  jobTitle: 'Senior Backend Engineer'
};

const GOOD_REPLY = JSON.stringify({
  summary: 'Backend engineer with 6 years building payments infrastructure — directly matching this role.',
  sections: [
    {
      heading: 'Experience',
      bullets: [
        'Senior Backend Engineer — PayFlow Inc — 2020-2026',
        'Built the payments ledger processing 2M transactions/day on Node.js and PostgreSQL — the same reliability work this role owns.',
        'Reduced p99 latency by 40%.'
      ]
    },
    { heading: 'Skills', bullets: ['Node.js · PostgreSQL · TypeScript · AWS'] }
  ]
});

/** The INVENTION attack: the JD mentions Kubernetes; the base resume never
 * does. An LLM that "helpfully" adds Kubernetes violates the constraint. */
const INVENTED_REPLY = JSON.stringify({
  summary: 'Backend engineer with 6 years building payments infrastructure and Kubernetes clusters.',
  sections: [
    {
      heading: 'Experience',
      bullets: ['Migrated 14 services to Kubernetes on AWS.']
    }
  ]
});

describe('factTokens — the traceability extraction', () => {
  it('extracts numbers, years, and camel/hyphen tech terms', () => {
    const tokens = factTokens('Built payments on Node.js processing 2M/day since 2020 with CI-CD.');
    expect(tokens).toContain('2');
    expect(tokens).toContain('2020');
    expect(tokens).toContain('node.js');
    expect(tokens).toContain('ci-cd');
  });
});

describe('validateNoInvention — every tailored claim traces to the base', () => {
  it('accepts a tailored output whose facts all appear in the base resume', () => {
    const tailored = parseTailoredReply(GOOD_REPLY)!;
    expect(tailored).not.toBeNull();
    expect(validateNoInvention(tailored, BASE, BASE.jobDescription)).toBe(true);
  });

  it('rejects a tailored output that adds a fact absent from the base (the JD is not a fact source)', () => {
    const tailored = parseTailoredReply(INVENTED_REPLY)!;
    expect(tailored).not.toBeNull();
    expect(validateNoInvention(tailored, BASE, BASE.jobDescription)).toBe(false);
  });
});

describe('parseTailoredReply — the LLM reply contract', () => {
  it('parses the JSON object out of surrounding prose', () => {
    const tailored = parseTailoredReply('Here you go:\n' + GOOD_REPLY + '\nThanks!');
    expect(tailored?.sections.length).toBe(2);
  });
  it('returns null for a malformed reply', () => {
    expect(parseTailoredReply('not json at all')).toBeNull();
    expect(parseTailoredReply('{"summary": 5, "sections": []}')).toBeNull();
    expect(parseTailoredReply('{"summary": "x", "sections": [{"heading": 3}]}')).toBeNull();
  });
});

describe('buildTailorPrompt — the steering states the constraint', () => {
  it('includes the base resume, the JD, and the no-invention rule', () => {
    const prompt = buildTailorPrompt(BASE);
    expect(prompt).toContain('NEVER invent');
    expect(prompt).toContain(BASE.text);
    expect(prompt).toContain(BASE.jobDescription);
  });
});

describe('tailorResume — the LLM step + the enforcement', () => {
  it('a good LLM reply → ok with the tailored content', async () => {
    const res = await tailorResume(BASE, async () => GOOD_REPLY);
    expect(res.ok).toBe(true);
    expect(res.tailored?.summary).toContain('6 years');
  });

  it('an INVENTING LLM reply → rejected: the fallback fires (the original attaches)', async () => {
    const res = await tailorResume(BASE, async () => INVENTED_REPLY);
    expect(res.ok).toBe(false);
    expect(res.error ?? '').toContain('no-invention');
  });

  it('an LLM failure/error → the fallback fires (never blocks the application)', async () => {
    const res = await tailorResume(BASE, async () => {
      throw new Error('gateway timeout');
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('gateway timeout');
  });

  it('a malformed reply → the fallback fires', async () => {
    const res = await tailorResume(BASE, async () => 'garbage not json');
    expect(res.ok).toBe(false);
  });
});

describe('buildDocx — the tailored document generation', () => {
  it('produces a valid docx zip whose document.xml carries the tailored text', () => {
    const tailored = parseTailoredReply(GOOD_REPLY)!;
    const buf = buildDocx({
      contactLine: BASE.contactLine,
      title: BASE.title,
      summary: tailored.summary,
      sections: tailored.sections
    });
    // The zip signature.
    expect(buf.subarray(0, 2).toString('ascii')).toBe('PK');
    // Find the document.xml local header and inflate the content.
    const idx = buf.indexOf(Buffer.from('word/document.xml'));
    expect(idx).toBeGreaterThan(0);
    // The local header: the name at +30, the compressed size at +18.
    const nameLen = buf.readUInt16LE(idx - 4);
    const compressedSize = buf.readUInt32LE(idx - 14);
    const dataStart = idx + nameLen;
    const xml = inflateRawSync(buf.subarray(dataStart, dataStart + compressedSize)).toString('utf8');
    expect(xml).toContain('payments ledger processing 2M transactions/day');
    expect(xml).toContain('ada@example.com');
    // The XML escapes the special characters.
    expect(xml).not.toContain('<w:t xml:space="preserve">a < b');
  });
});
