import { LLM_BASE_URL, LLM_MODEL, getApiKey } from './config';
import { setDefaultAutoSelectFamily } from 'node:net';

/**
 * Happy Eyeballs (autoSelectFamily): on networks where IPv6 is routed into a
 * black hole, node's default "try A first, then AAAA" leaves fetch hanging
 * until timeout. Enabling autoSelectFamily makes the socket race both address
 * families and use whichever connects first. Best-effort: older Node builds
 * lack the API, so failures are swallowed.
 */
try {
  setDefaultAutoSelectFamily(true);
} catch {
  // API unavailable on this Node — fall back to default connection behavior.
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Parse a chat-completions SSE stream body into token deltas.
 * Handles chunked lines, multi-line buffers, [DONE], and data lines that
 * span buffer boundaries.
 */
export function parseSseChunk(buffer: string): { deltas: string[]; rest: string } {
  const deltas: string[] = [];
  // Normalize CRLF; split on newlines. Keep the last incomplete line as rest.
  const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const rest = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') continue;
    try {
      const json = JSON.parse(payload);
      const delta = json?.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        deltas.push(delta);
      }
    } catch {
      // skip malformed lines
    }
  }
  return { deltas, rest };
}

/**
 * Stream a chat completion from the hard-coded endpoint.
 * Calls onDelta for each token delta; resolves with the full text.
 */
export async function streamChat(
  messages: ChatMessage[],
  onDelta: (delta: string) => void,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const apiKey = getApiKey();
  const res = await fetchImpl(`${LLM_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages,
      stream: true
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`LLM request failed (${res.status}): ${body}`);
  }
  if (!res.body) {
    throw new Error('LLM response has no body');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { deltas, rest } = parseSseChunk(buffer);
    buffer = rest;
    for (const d of deltas) {
      full += d;
      onDelta(d);
    }
  }
  // flush any trailing complete lines left in the buffer
  const trailing = parseSseChunk(buffer + '\n');
  for (const d of trailing.deltas) {
    full += d;
    onDelta(d);
  }

  return full;
}
