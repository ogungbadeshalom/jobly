// Issue #157: agent learning/memory via the Graphiti gateway.
// Unit tests for the memory client (mock HTTP): add/search happy path,
// 500/offline fallback to the local append-only JSON, local round-trip,
// episode/fact builders, and company-history prompt context.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MemoryClient,
  reflectionEpisode,
  learnedAnswerFact,
  profileCorrectionFacts,
  companyContextBlock
} from '../src/main/memory';

const dirs: string[] = [];
function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'jobly-memory-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function okFetch(body: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

describe('MemoryClient add/search (gateway happy path)', () => {
  it('addEpisode POSTs to {base}/memory with the episode payload and returns true', async () => {
    let url = '';
    let body: unknown = null;
    const fetchImpl = (async (_u: unknown, init?: { body?: string }) => {
      url = String(_u);
      body = JSON.parse(init?.body ?? '{}');
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch;
    const client = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl, localDir: tmpDir() });
    const ok = await client.addEpisode('applied to Acme, 3 fields learned', 'jobly-user1');
    expect(ok).toBe(true);
    expect(url).toBe('http://vps:8005/memory');
    expect(body).toMatchObject({ group_id: 'jobly-user1' });
  });

  it('searchFacts GETs {base}/memory/search and returns fact strings', async () => {
    let url = '';
    const fetchImpl = (async (u: unknown) => {
      url = String(u);
      return new Response(
        JSON.stringify({ facts: ['user applied to Acme on 2026-01-01', 'user prefers no sponsorship questions'] }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;
    const client = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl, localDir: tmpDir() });
    const facts = await client.searchFacts('Acme', 'jobly-user1');
    expect(url).toBe('http://vps:8005/memory/search?query=Acme&group_id=jobly-user1');
    expect(facts).toEqual(['user applied to Acme on 2026-01-01', 'user prefers no sponsorship questions']);
  });
});

describe('MemoryClient local fallback (never fail a run)', () => {
  it('falls back to the local JSON file on HTTP 500 and addEpisode still resolves true', async () => {
    const dir = tmpDir();
    const fetchImpl = (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch;
    const client = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl, localDir: dir });
    const ok = await client.addEpisode('episode text', 'jobly-user1');
    expect(ok).toBe(true);
    const raw = JSON.parse(readFileSync(join(dir, 'memory.json'), 'utf8')) as {
      episodes: Array<{ text: string }>;
    };
    expect(raw.episodes[0].text).toBe('episode text');
  });

  it('falls back to the local file when the gateway is unreachable (fetch throws)', async () => {
    const dir = tmpDir();
    const fetchImpl = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const client = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl, localDir: dir });
    expect(await client.addEpisode('e1', 'g1')).toBe(true);
    expect(await client.addFact('user linkedin is X', 'g1')).toBe(true);
    const facts = await client.searchFacts('linkedin', 'g1');
    expect(facts).toEqual(['user linkedin is X']);
  });

  it('local file round-trip: add, search back by substring match', async () => {
    const dir = tmpDir();
    const never = (async () => {
      throw new Error('no network in this test');
    }) as unknown as typeof fetch;
    const client = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl: never, localDir: dir });
    await client.addFact('user applied to Acme — rejected', 'jobly-u');
    await client.addFact('user prefers no auto submit', 'jobly-u');
    expect(await client.searchFacts('acme', 'jobly-u')).toEqual(['user applied to Acme — rejected']);
    expect(await client.searchFacts('nothing matches this', 'jobly-u')).toEqual([]);
  });

  it('offline search is empty (never throws), offline addEpisode still returns true', async () => {
    const dir = tmpDir();
    const fetchImpl = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
    const client = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl, localDir: dir });
    expect(await client.searchFacts('x', 'g')).toEqual([]);
    expect(await client.addEpisode('e', 'g')).toBe(true);
  });
});

describe('episode/fact builders (pure)', () => {
  it('reflectionEpisode summarizes applied/skipped/corrections', () => {
    const ep = reflectionEpisode({
      applied: [{ company: 'Acme', title: 'SWE' }],
      skipped: [{ company: 'Globex', reasons: ['ban-avoidance do-not-apply'] }],
      corrections: ['user fixed notice period to "immediately"']
    });
    expect(ep).toContain('Applied to Acme (SWE)');
    expect(ep).toContain('Skipped Globex');
    expect(ep).toContain('user fixed notice period');
  });

  it('reflectionEpisode with nothing learned still produces an episode', () => {
    const ep = reflectionEpisode({ applied: [], skipped: [], corrections: [] });
    expect(typeof ep).toBe('string');
    expect(ep.length).toBeGreaterThan(0);
  });

  it('learnedAnswerFact formats question → value with company when known', () => {
    expect(learnedAnswerFact('Notice period?', '2 weeks', 'Acme')).toBe(
      'Answer learned for Acme applications: "Notice period?" → "2 weeks"'
    );
    expect(learnedAnswerFact('Notice period?', '2 weeks')).toBe(
      'Learned answer: "Notice period?" → "2 weeks"'
    );
  });

  it('profileCorrectionFacts reports only changed fields', () => {
    const facts = profileCorrectionFacts(
      { name: 'Ada', email: 'a@x.com', phone: '', location: '' },
      { name: 'Ada', email: 'ada@new.com', phone: '555', location: '' }
    );
    expect(facts).toEqual([
      "User's email is ada@new.com",
      "User's phone is 555"
    ]);
  });

  it('profileCorrectionFacts is empty when nothing changed', () => {
    const p = { name: 'A', email: 'e', phone: '', location: '' };
    expect(profileCorrectionFacts(p, p)).toEqual([]);
  });
});

describe('company-history prompt context', () => {
  it('returns a context block when facts exist for the company', async () => {
    const dir = tmpDir();
    const client = new MemoryClient({
      baseUrl: 'http://vps:8005',
      fetchImpl: (async () => {
        throw new Error('offline — local fallback');
      }) as unknown as typeof fetch,
      localDir: dir
    });
    await client.addFact('User applied to Acme (SWE) — awaiting review', 'jobly-u');
    await client.addFact('User applied to OtherCo — rejected', 'jobly-u');
    const block = companyContextBlock(await client.searchFacts('Acme', 'jobly-u'), 'Acme');
    expect(block).toContain('Prior history with Acme');
    expect(block).toContain('awaiting review');
    expect(block).not.toContain('OtherCo');
  });

  it('returns empty string when nothing is stored', () => {
    expect(companyContextBlock([], 'Acme')).toBe('');
  });

  it('local file persists across client instances (survives restart)', async () => {
    const dir = tmpDir();
    const offline = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const first = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl: offline, localDir: dir });
    await first.addFact('user does NOT want sponsorship questions auto-answered', 'jobly-u');
    const second = new MemoryClient({ baseUrl: 'http://vps:8005', fetchImpl: offline, localDir: dir });
    expect(await second.searchFacts('sponsorship', 'jobly-u')).toEqual([
      'user does NOT want sponsorship questions auto-answered'
    ]);
  });

  it('disabled client never touches network or disk', async () => {
    const dir = tmpDir();
    const client = new MemoryClient({ baseUrl: '', enabled: false, localDir: dir });
    expect(await client.addEpisode('e', 'g')).toBe(false);
    expect(await client.searchFacts('q', 'g')).toEqual([]);
    expect(existsSync(join(dir, 'memory.json'))).toBe(false);
  });
});
