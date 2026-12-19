import { describe, expect, it } from 'vitest';

import {
  matchFields,
  cosineSimilarity,
  fetchEmbeddings,
  type EmbedFn,
  type MatcherField,
} from '../src/main/field-matcher';

const PROFILE_KEYS = [
  'first_name',
  'last_name',
  'full_name',
  'email',
  'phone',
  'linkedin',
  'github',
  'website',
  'location',
  'address',
  'resume',
] as const;

function f(partial: Partial<MatcherField> & { id: string }): MatcherField {
  return {
    label: '',
    nameAttr: null,
    ariaLabel: null,
    placeholder: null,
    type: 'text',
    ...partial,
  };
}

describe('rule matcher', () => {
  it('maps standard fields by exact label', async () => {
    const fields = [
      f({ id: 'f1', label: 'First name' }),
      f({ id: 'f2', label: 'Email' }),
      f({ id: 'f3', label: 'Phone' }),
    ];
    const result = await matchFields(fields, PROFILE_KEYS, { embed: null });
    expect(result.mappings.f1).toEqual({ profileKey: 'first_name', confidence: 1, source: 'rule' });
    expect(result.mappings.f2).toEqual({ profileKey: 'email', confidence: 1, source: 'rule' });
    expect(result.mappings.f3).toEqual({ profileKey: 'phone', confidence: 1, source: 'rule' });
  });

  it('uses nameAttr, ariaLabel and placeholder as label-resolution fallbacks', async () => {
    const fields = [
      f({ id: 'f1', nameAttr: 'job_application[first_name]' }),
      f({ id: 'f2', ariaLabel: 'Your email address' }),
      f({ id: 'f3', placeholder: 'Enter phone number' }),
    ];
    const result = await matchFields(fields, PROFILE_KEYS, { embed: null });
    expect(result.mappings.f1.profileKey).toBe('first_name');
    expect(result.mappings.f1.source).toBe('rule');
    expect(result.mappings.f2.profileKey).toBe('email');
    expect(result.mappings.f3.profileKey).toBe('phone');
  });

  it('maps aliases', async () => {
    const fields = [
      f({ id: 'a', label: 'Surname' }),
      f({ id: 'b', label: 'Portfolio URL' }),
      f({ id: 'c', label: 'City' }),
      f({ id: 'd', label: 'Mobile number' }),
      f({ id: 'e', label: 'CV / Résumé upload', type: 'file' }),
    ];
    const result = await matchFields(fields, PROFILE_KEYS, { embed: null });
    expect(result.mappings.a.profileKey).toBe('last_name');
    expect(result.mappings.b.profileKey).toBe('website');
    expect(result.mappings.c.profileKey).toBe('location');
    expect(result.mappings.d.profileKey).toBe('phone');
    expect(result.mappings.e.profileKey).toBe('resume');
  });

  it('maps linkedin and github before the generic website rule', async () => {
    const fields = [f({ id: 'a', label: 'LinkedIn profile' }), f({ id: 'b', label: 'GitHub' })];
    const result = await matchFields(fields, PROFILE_KEYS, { embed: null });
    expect(result.mappings.a.profileKey).toBe('linkedin');
    expect(result.mappings.b.profileKey).toBe('github');
  });
});

describe('embedding matcher', () => {
  // Deterministic fake: similarity is higher when the two words share the
  // same "topic letter". Vectors are unit-length-ish 2D points.
  const fakeEmbed: EmbedFn = (texts) =>
    texts.map((t) => {
      const topic = /email|mail|inbox|messag/i.test(t)
        ? [1, 0]
        : /phone|mobile|call/i.test(t)
          ? [0, 1]
          : [0.7071, 0.7071];
      return topic;
    });

  it('falls through to embeddings for labels the rules miss', async () => {
    const fields = [
      f({ id: 'rule', label: 'Email' }),
      f({ id: 'emb', label: 'Primary messaging destination' }),
      f({ id: 'none', label: 'What is your favorite color?' }),
    ];
    const result = await matchFields(fields, ['email', 'phone'], { embed: fakeEmbed });
    expect(result.mappings.rule.source).toBe('rule');
    expect(result.mappings.emb).toEqual({
      profileKey: 'email',
      confidence: expect.any(Number),
      source: 'embedding',
    });
    expect(result.mappings.none).toEqual({ profileKey: null, confidence: 0, source: 'unmatched' });
  });

  it('rejects matches below the threshold', async () => {
    // Only one topic, so all candidates get the same vector -> sim 1 with
    // everything... instead make a strict fake that simulates ambiguity.
    const ambiguous: EmbedFn = (texts) =>
      texts.map((t) => (/phone/i.test(t) ? [0, 1] : [0.6, 0.8]));
    const fields = [f({ id: 'x', label: 'Contact preference' })];
    const result = await matchFields(fields, ['phone'], {
      embed: ambiguous,
      threshold: 0.99,
    });
    // 0.6*0 + 0.8*1 = 0.8 < 0.99 -> unmatched
    expect(result.mappings.x.source).toBe('unmatched');
  });

  it('works when embed is provided but returns no candidates', async () => {
    const result = await matchFields([], PROFILE_KEYS, { embed: fakeEmbed });
    expect(Object.keys(result.mappings)).toHaveLength(0);
  });

  it('only offers keys from the provided profile-keys list', async () => {
    const only: typeof PROFILE_KEYS = ['email', 'phone'];
    const fields = [f({ id: 'x', label: 'Primary inbox address' })];
    const result = await matchFields(fields, only, { embed: fakeEmbed });
    expect(result.mappings.x.profileKey).toBe('email');
  });
});

describe('cosineSimilarity', () => {
  it('handles orthogonal, parallel and zero vectors', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([2, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe('fetchEmbeddings (real endpoint shape)', () => {
  it('POSTs an OpenAI-shaped /embeddings request and parses bge-m3 vectors', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          data: [
            { embedding: [0.1, 0.2] },
            { embedding: [0.3, 0.4] },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const vectors = await fetchEmbeddings(['hello', 'world'], {
      baseUrl: 'https://freeinference.org/v1',
      apiKey: 'test-key',
      fetchImpl: fakeFetch,
    });

    expect(vectors).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://freeinference.org/v1/embeddings');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe('bge-m3');
    expect(body.input).toEqual(['hello', 'world']);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-key');
  });

  it('throws on non-2xx responses', async () => {
    const fakeFetch = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
    await expect(
      fetchEmbeddings(['x'], { baseUrl: 'https://x/v1', apiKey: 'k', fetchImpl: fakeFetch }),
    ).rejects.toThrow(/embeddings/i);
  });
});
