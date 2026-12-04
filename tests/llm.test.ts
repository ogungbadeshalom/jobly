import { describe, it, expect } from 'vitest';
import { parseSseChunk } from '../src/main/llm';

describe('parseSseChunk', () => {
  it('extracts deltas from complete data lines', () => {
    const body =
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n';
    const { deltas, rest } = parseSseChunk(body);
    expect(deltas).toEqual(['Hel', 'lo']);
    expect(rest).toBe('');
  });

  it('keeps incomplete trailing line as rest', () => {
    const body =
      'data: {"choices":[{"delta":{"content":"a"}}]}\n' +
      'data: {"choices":[{"delta":{"content":"b"}}]}';
    const { deltas, rest } = parseSseChunk(body);
    expect(deltas).toEqual(['a']);
    expect(rest).toBe('data: {"choices":[{"delta":{"content":"b"}}]}');
  });

  it('skips [DONE] and role-only deltas', () => {
    const body =
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n' +
      'data: [DONE]\n';
    const { deltas } = parseSseChunk(body);
    expect(deltas).toEqual([]);
  });

  it('skips malformed JSON lines without throwing', () => {
    const body = 'data: not-json{{}\ndata: {"choices":[{"delta":{"content":"ok"}}]}\n';
    const { deltas } = parseSseChunk(body);
    expect(deltas).toEqual(['ok']);
  });

  it('reassembly across buffer boundaries yields full text', () => {
    const full =
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"world"}}]}\n\n' +
      'data: [DONE]\n\n';
    // split at awkward byte positions
    for (const cut of [5, 20, 40, 55, 70]) {
      const a = parseSseChunk(full.slice(0, cut));
      const b = parseSseChunk(a.rest + full.slice(cut) + '\n');
      expect(a.deltas.concat(b.deltas).join('')).toBe('Hello world');
    }
  });
});
