// VPS gateway model (v0.3.1): the LLM client calls the user's VPS gateway,
// which injects the API key server-side. The app ships with NO key and NO
// key errors are possible:
//   - gateway URL is engraved (hard-coded) next to the JobPond VPS default,
//     with a dev-only env override (JOBLY_LLM_GATEWAY_URL).
//   - missing JOBLY_LLM_API_KEY never throws.
//   - a key is only sent in direct-dev mode (override URL + key set).
//   - gateway unreachable / 5xx degrades gracefully: the chat surfaces a
//     friendly narration instead of a raw IPC error dump.
import { describe, it, expect, vi } from 'vitest';

describe('gateway URL resolution (engraved, dev-override)', () => {
  it('defaults to the engraved VPS gateway URL when no env vars are set', async () => {
    const { resolveLlmGatewayUrl, LLM_GATEWAY_DEFAULT } = await import('../src/main/config');
    expect(LLM_GATEWAY_DEFAULT).toMatch(/^https?:\/\//);
    expect(resolveLlmGatewayUrl({})).toBe(LLM_GATEWAY_DEFAULT);
  });

  it('honors JOBLY_LLM_GATEWAY_URL as a dev override', async () => {
    const { resolveLlmGatewayUrl } = await import('../src/main/config');
    expect(resolveLlmGatewayUrl({ JOBLY_LLM_GATEWAY_URL: 'http://127.0.0.1:9999/v1' })).toBe(
      'http://127.0.0.1:9999/v1'
    );
  });
});

describe('no-key no-throw', () => {
  it('getApiKey returns undefined instead of throwing when no key exists', async () => {
    const { getApiKey } = await import('../src/main/config');
    expect(() => getApiKey({} /* no env, no resources */)).not.toThrow();
    expect(getApiKey({})).toBeUndefined();
  });
});

describe('streamChat uses the gateway without credentials', () => {
  it('POSTs to the gateway /chat/completions with NO Authorization header by default', async () => {
    let calledUrl = '';
    let calledHeaders: Record<string, string> = {};
    const fetchImpl = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      calledUrl = String(url);
      calledHeaders = init?.headers ?? {};
      return new Response(
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    }) as unknown as typeof fetch;

    const { streamChat } = await import('../src/main/llm');
    await streamChat([{ role: 'user', content: 'hello' }], () => {}, fetchImpl);

    expect(calledUrl).toBe(`${(await import('../src/main/config')).LLM_GATEWAY_DEFAULT}/chat/completions`);
    expect(calledHeaders.Authorization).toBeUndefined();
  });

  it('sends Bearer auth ONLY in direct-dev mode (override URL + key set)', async () => {
    vi.doMock('../src/main/config', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../src/main/config')>();
      return {
        ...actual,
        LLM_BASE_URL: 'http://127.0.0.1:9999/v1',
      };
    });
    try {
      process.env.JOBLY_LLM_GATEWAY_URL = 'http://127.0.0.1:9999/v1';
      process.env.JOBLY_LLM_API_KEY = 'dev-key';
      let calledHeaders: Record<string, string> = {};
      const fetchImpl = (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
        calledHeaders = init?.headers ?? {};
        return new Response('data: [DONE]\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }) as unknown as typeof fetch;

      const { streamChat } = await import('../src/main/llm');
      await streamChat([{ role: 'user', content: 'hello' }], () => {}, fetchImpl);
      expect(calledHeaders.Authorization).toBe('Bearer dev-key');
    } finally {
      delete process.env.JOBLY_LLM_GATEWAY_URL;
      delete process.env.JOBLY_LLM_API_KEY;
      vi.doUnmock('../src/main/config');
      vi.resetModules();
    }
  });
});

describe('engraved LLM_MODEL stays on a served model (QA r45 regression)', () => {
  // The direct-dev endpoint (freeinference) returns 503 for models it does not
  // serve. QA round 45 (#521) found config.ts engraved `glm-5.3-flash`, which
  // freeinference does NOT serve (only `deepseek-v4-flash` answers 200), so the
  // new key could not power a single LLM call until the model was corrected.
  // Guard the engraved model against regressing to an unserved value.
  it('LLM_MODEL is the known-served direct-dev model (not glm-5.3-flash)', async () => {
    const { LLM_MODEL } = await import('../src/main/config');
    expect(LLM_MODEL).toBe('deepseek-v4-flash');
    expect(LLM_MODEL).not.toMatch(/glm-5\.[\w.]+-flash/i);
  });
});

describe('gateway failure degrades gracefully', () => {
  it('streamChat throws a gateway-unreachable error tagged for graceful narration', async () => {
    const fetchImpl = (async () => new Response('down', { status: 503 })) as unknown as typeof fetch;
    const { streamChat } = await import('../src/main/llm');
    await expect(
      streamChat([{ role: 'user', content: 'hello' }], () => {}, fetchImpl)
    ).rejects.toThrow(/gateway/i);
  });

  it('chat send surfaces friendly narration, not a raw error, when the gateway is down', async () => {
    vi.resetModules();
    vi.doMock('../src/main/llm', () => ({
      streamChat: vi.fn(async () => {
        throw new Error('LLM gateway request failed (503)');
      }),
    }));
    const { handleChatSend } = await import('../src/main/chat');
    const store = {
      loadMessages: () => [],
      appendMessage: (_c: number, role: string, content: string) => ({ role, content }),
      maybeAutoTitle: () => {},
    };
    const result = await handleChatSend(
      store as never,
      1,
      'hello there',
      { onDelta: () => {}, onStatus: () => {} }
    );
    const text: string = (result.assistant as { content: string }).content;
    expect(text).toMatch(/gateway|unavailable/i);
    expect(text).not.toMatch(/JOBLY_LLM_API_KEY|Error:|\(503\)/);
    vi.doUnmock('../src/main/llm');
  });
});
