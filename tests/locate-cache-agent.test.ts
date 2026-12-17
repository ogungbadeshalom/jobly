import { describe, it, expect, vi } from 'vitest';
import { LocateCache, pageFingerprint } from '../src/main/locate-cache';
import { makeLlmCall, LlmCallFn } from '../src/main/llm-mapper';
import { resolveLocateModel, LLM_MODEL } from '../src/main/config';

/**
 * Wiring contract: the locate cache sits in front of any model-backed
 * locator resolution. A cache hit means the model call is NEVER made (mock
 * spy assertion); a miss resolves, verifies, and stores.
 */

describe('locate cache wiring — hit skips the model call (mock)', () => {
  it('a warm cache entry prevents the model call; a miss calls it once and stores', async () => {
    const cache = new LocateCache();
    const fp = pageFingerprint({ url: 'https://x/apply', domStructure: 'form>input[name=email]' });
    const modelCall = vi.fn(async (prompt: string) =>
      prompt.includes('phone') ? 'input[name="phone"]' : 'input[name="email"]'
    );
    const resolveLocator = async (description: string): Promise<string> => {
      const hit = cache.get(fp, description);
      if (hit) return hit; // cache hit — the model call is skipped entirely
      const selector = await modelCall(`locate: ${description}`);
      cache.set(fp, description, selector);
      return selector;
    };

    // First resolve: miss → model called once, stored.
    expect(await resolveLocator('the email input field')).toBe('input[name="email"]');
    expect(modelCall).toHaveBeenCalledTimes(1);
    // Second resolve of the SAME field on the SAME page: cache hit → NO model call.
    expect(await resolveLocator('the email input field')).toBe('input[name="email"]');
    expect(modelCall).toHaveBeenCalledTimes(1);
    // A different field still misses.
    expect(await resolveLocator('the phone number field')).toBe('input[name="phone"]');
    expect(modelCall).toHaveBeenCalledTimes(2);
  });

  it('makeLlmCall accepts a model override (locate-model split seam)', async () => {
    // The split seam: makeLlmCall({ model }) sends the configured model in
    // the request body. Asserted via a fake fetch (no network).
    const bodies: Array<Record<string, unknown>> = [];
    const fakeFetch = (async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '{}' } }] })
      } as unknown as Response;
    }) as unknown as typeof fetch;
    const call: LlmCallFn = makeLlmCall({ fetchImpl: fakeFetch, model: 'glm-5.3-flash' });
    await call('locate this field');
    expect(bodies[0].model).toBe('glm-5.3-flash');
  });

  it('resolveLocateModel defaults to the current model (graceful split)', () => {
    expect(resolveLocateModel({}, {})).toBe(LLM_MODEL);
  });
});
