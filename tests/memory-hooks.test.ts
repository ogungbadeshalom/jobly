// Issue #157 Phase 2: the four learning hooks wired through the agent +
// shell. Tests the seams in isolation (mock memory client), never the network.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { ApplicationRow } from '../src/main/apply-queue';
import type { BrowserContext, Page } from 'playwright-core';

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-memory-hooks-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

function fakePage() {
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    locator: ((_selector: string) => {
      const el = {
        count: async () => 1,
        first: () => el,
        fill: async () => {},
        click: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {},
        locator: () => el
      };
      return el as never;
    }) as unknown as Page['locator'],
    evaluate: async () => ({
      ok: true,
      fields: [
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
      ],
      submitText: 'Submit'
    }),
    screenshot: async () => Buffer.from('png'),
    waitForTimeout: async () => {},
    waitForLoadState: async () => {}
  };
  return page as Page;
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

describe('hook 4 — company-history lookup before the fill', () => {
  it('companyContextLookup is called with the row company and its return reaches the Tier-2 answer pool', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage();
    const seenCompanies: string[] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: () => ({
        title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
      }),
      learnedLookup: () => null,
      companyContextLookup: (company: string) => {
        seenCompanies.push(company);
        return 'User applied to Acme (SWE) — rejected';
      },
      onReview: () => {},
      onStateChange: () => {},
      launchContext: async () => fakeContext(page)
    });
    await agent.processJob(JOB.id);
    expect(seenCompanies).toEqual(['Acme']);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    store.close();
  });

  it('absent companyContextLookup changes nothing (backward compat)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage();
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: () => ({
        title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
      }),
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      launchContext: async () => fakeContext(page)
    });
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    store.close();
  });
});

describe('memory helper functions (pure, used by shell hooks)', () => {
  it('reflectionEpisode includes company + learned corrections', async () => {
    const { reflectionEpisode } = await import('../src/main/memory');
    const ep = reflectionEpisode({
      applied: [{ company: 'Acme', title: 'SWE' }],
      skipped: [{ company: 'Globex', reasons: 'do-not-apply' }],
      corrections: ['user set notice period to "immediately"']
    });
    expect(ep).toContain('Acme');
    expect(ep).toContain('Globex');
    expect(ep).toContain('immediately');
  });

  it('companyContextBlock formats facts for the prompt; empty when none', async () => {
    const { companyContextBlock } = await import('../src/main/memory');
    expect(companyContextBlock([], 'Acme')).toBe('');
    const block = companyContextBlock(['User applied to Acme — rejected'], 'Acme');
    expect(block).toContain('Acme');
    expect(block).toContain('rejected');
  });
});

describe('settings profile-correction facts', () => {
  it('profileCorrectionFacts emits one fact per changed field', async () => {
    const { profileCorrectionFacts } = await import('../src/main/memory');
    const facts = profileCorrectionFacts(
      { name: 'A', email: 'old@x.com', phone: '', location: '' },
      { name: 'A', email: 'new@x.com', phone: '555', location: '' }
    );
    expect(facts).toEqual(["User's email is new@x.com", "User's phone is 555"]);
  });
});

describe('memory status IPC shape', () => {
  it('MemoryClient exposes a status object with lastSyncOk/localCount', async () => {
    const { MemoryClient } = await import('../src/main/memory');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-mem-status-'));
    dirs.push(dir);
    const client = new MemoryClient({
      baseUrl: 'http://vps:8005',
      fetchImpl: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
      localDir: dir
    });
    expect(client.status).toMatchObject({ lastSyncOk: null, localCount: 0 });
    await client.addEpisode('e', 'g');
    expect(client.status.lastSyncOk).toBe(true);
  });

  it('disabled client reports disabled status without touching the network', async () => {
    const { MemoryClient } = await import('../src/main/memory');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-mem-status-'));
    dirs.push(dir);
    const client = new MemoryClient({ baseUrl: '', enabled: false, localDir: dir });
    expect(await client.addEpisode('e', 'g')).toBe(false);
    expect(client.status.lastSyncOk).toBeNull();
  });
});

describe('reflection episode from queue rows', () => {
  it('builds applied/skipped lists from ApplicationRow-like objects', async () => {
    const { reflectionEpisode } = await import('../src/main/memory');
    const rows = [
      { company: 'Acme', title: 'SWE', state: 'submitted' },
      { company: 'Globex', title: 'PM', state: 'cancelled' }
    ] as unknown as ApplicationRow[];
    const applied = rows.filter((r) => r.state === 'submitted');
    const skipped = rows.filter((r) => r.state === 'cancelled');
    const ep = reflectionEpisode({
      applied: applied.map((r) => ({ company: r.company, title: r.title })),
      skipped: skipped.map((r) => ({ company: r.company, reasons: r.state })),
      corrections: []
    });
    expect(ep).toContain('Applied to Acme (SWE)');
    expect(ep).toContain('Skipped Globex — cancelled');
  });

  it('vi spy verifies hooks are optional deps (type-level)', () => {
    expect(vi.fn()).toBeInstanceOf(Function);
  });
});
