/**
 * Prepared-answer planner — Actify delta 1 (#528).
 *
 * The real delta from the Actify research (docs/RESEARCH-actify-form-fill-method.md §3.1):
 * answers are PRE-GENERATED as a complete per-job set BEFORE the fill loop runs, so the
 * filler is a deterministic executor — no per-field LLM improvisation mid-fill, no
 * cross-job answer leak, and every unknown is surfaced as "ask/plan first" instead of a
 * guess. This is the module that builds that complete prepared set in ONE pass.
 */
import { describe, it, expect } from 'vitest';
import {
  buildPreparedAnswerSet,
  type PreparedPlannerDeps,
} from '../src/main/prepared-answers';

const commonDeps = (over: Partial<PreparedPlannerDeps> = {}): PreparedPlannerDeps => ({
  profile: {
    name: 'Shalom Ogungbade',
    email: 'badeshalom@gmail.com',
    phone: '+1 555 010 7788',
    location: 'Lagos, Nigeria',
  },
  resolveStored: () => null, // no library hits by default
  draft: async () => ({ ok: true, drafts: [] }),
  now: () => 1735600000000,
  ...over,
});

describe('buildPreparedAnswerSet — deterministic-first pre-generation', () => {
  it('fills text fields deterministically from profile facts (name/email/phone/location)', async () => {
    const fields = [
      { id: 'f1', label: 'Full name', nameAttr: 'name', type: 'text' },
      { id: 'f2', label: 'Email address', nameAttr: 'email', type: 'email' },
      { id: 'f3', label: 'Phone', nameAttr: 'phone', type: 'tel' },
      { id: 'f4', label: 'Location', nameAttr: 'city', type: 'text' },
    ];
    const set = await buildPreparedAnswerSet(fields, commonDeps());
    expect(set.answers.f1).toMatchObject({ answer: 'Shalom Ogungbade', status: 'resolved' });
    expect(set.answers.f2).toMatchObject({ answer: 'badeshalom@gmail.com', status: 'resolved' });
    expect(set.answers.f3).toMatchObject({ answer: '+1 555 010 7788', status: 'resolved' });
    expect(set.answers.f4).toMatchObject({ answer: 'Lagos, Nigeria', status: 'resolved' });
    expect(set.review).toEqual([]);
  });

  it('resolves a choice field to the stored value when the library has it', async () => {
    const fields = [
      { id: 'f1', label: 'Work authorization status', nameAttr: 'workAuth', type: 'select', options: ['Yes', 'No'] },
    ];
    const deps = commonDeps({ resolveStored: () => 'Yes' });
    const set = await buildPreparedAnswerSet(fields, deps);
    expect(set.answers.f1).toMatchObject({ answer: 'Yes', status: 'resolved' });
    expect(set.draftCalls).toBe(0);
  });

  it('drafts the remaining questions in ONE batched LLM call, not per field', async () => {
    let draftCalls = 0;
    const fields = [
      { id: 'g1', label: 'Describe your relevant work experience', nameAttr: 'experience', type: 'textarea' },
      { id: 'g2', label: 'What interests you about this role?', nameAttr: 'interests', type: 'textarea' },
    ];
    const deps = commonDeps({
      draft: async (batch) => {
        draftCalls++;
        return {
          ok: true,
          drafts: batch.map((f) => ({ id: f.id, answer: 'drafted-' + f.id, evidence: ['profile'] })),
        };
      },
    });
    const set = await buildPreparedAnswerSet(fields, deps);
    expect(set.answers.g1).toMatchObject({ answer: 'drafted-g1', status: 'drafted' });
    expect(set.answers.g2).toMatchObject({ answer: 'drafted-g2', status: 'drafted' });
    expect(draftCalls).toBe(1); // ONE pre-generation call for ALL gaps
    expect(set.review).toEqual([]);
  });

  it('NEVER drafts a signature/legal-attestation field — holds it for review', async () => {
    let draftCalls = 0;
    const fields = [
      { id: 's1', label: 'I hereby attest and sign the agreement', nameAttr: 'signature', type: 'text' },
      { id: 'g1', label: 'Describe your work history', nameAttr: 'history', type: 'textarea' },
    ];
    const deps = commonDeps({
      draft: async (batch) => {
        draftCalls++;
        return { ok: true, drafts: batch.map((f) => ({ id: f.id, answer: 'x', evidence: [] })) };
      },
    });
    const set = await buildPreparedAnswerSet(fields, deps);
    expect(set.answers.s1).toBeUndefined(); // never auto-filled
    expect(set.review).toContain('s1');
    expect(set.answers.g1).toBeDefined();
    // the signature field must not have been offered to the drafter
    expect(draftCalls).toBe(1);
  });

  it('treats a gap the drafter cannot answer as "ask/plan first" (not improvised)', async () => {
    const fields = [{ id: 'x1', label: 'Desired annual salary', nameAttr: 'salary', type: 'text' }];
    const deps = commonDeps({
      draft: async () => ({ ok: true, drafts: [] }), // declined
    });
    const set = await buildPreparedAnswerSet(fields, deps);
    expect(set.answers.x1).toBeUndefined();
    expect(set.askFirst).toContain('x1');
    expect(set.review).toContain('x1');
  });

  it('preference questions resolve to policy defaults without an LLM call', async () => {
    const fields = [{ id: 'p1', label: 'Are you willing to travel?', nameAttr: 'travel', type: 'text' }];
    let draftCalls = 0;
    const deps = commonDeps({
      draft: async (b) => { draftCalls++; return { ok: true, drafts: [] }; },
    });
    const set = await buildPreparedAnswerSet(fields, deps);
    expect(set.answers.p1).toMatchObject({ answer: 'Yes, open to travel as required', status: 'resolved' });
    expect(draftCalls).toBe(0);
  });

  it('a draft that fails validation (empty/oversized) goes to review, not to the set', async () => {
    const fields = [{ id: 'v1', label: 'Tell us about yourself', nameAttr: 'bio', type: 'textarea' }];
    const deps = commonDeps({
      draft: async () => ({ ok: true, drafts: [{ id: 'v1', answer: 'x'.repeat(600), evidence: [] }] }),
    });
    const set = await buildPreparedAnswerSet(fields, deps);
    expect(set.answers.v1).toBeUndefined();
    expect(set.review).toContain('v1');
  });
});