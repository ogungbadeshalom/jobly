import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  shouldUseMockJobPond,
  buildMockJobs,
  mockAtsFormHtml,
  MOCK_EXPERIENCE_QUESTION,
  startMockJobPond
} from '../src/main/mock-jobpond';
import { resolveJobPondUrl, JOBPOND_VPS_DEFAULT } from '../src/main/jobpond-url';
import { assertAgentWindowIsolated } from '../src/main/apply-agent';

/**
 * QA-blocker regression tests (docs/qa-report.md, first-run QA 2026-12-04).
 */

describe('QA blocker 1: preload path matches built output', () => {
  it('src/main/index.ts references ../preload/index.mjs (what electron-vite emits)', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    expect(src).toContain("../preload/index.mjs");
    expect(src).not.toMatch(/preload[^\n]*index\.js['"]/);
  });

  // CI runs `npm test` without a prior `npm run build`, so only assert the
  // emitted artifacts when out/ exists locally.
  const built = existsSync(join(__dirname, '..', 'out', 'preload'));
  it.skipIf(!built)(
    'the built preload exists as .mjs and the built main references it',
    () => {
    // `npm run build` ran locally — assert the emitted artifacts rather than
    // trusting the config.
    const outMain = join(__dirname, '..', 'out', 'main', 'index.js');
    const outPreloadMjs = join(__dirname, '..', 'out', 'preload', 'index.mjs');
    expect(existsSync(outPreloadMjs)).toBe(true);
    const main = readFileSync(outMain, 'utf8');
    expect(main).toContain('../preload/index.mjs');
    expect(main).not.toMatch(/preload[^\n]*index\.js['"]/);
    }
  );
});

describe('QA blocker 2: agent never touches the main window', () => {
  it('throws when handed a main-window id', () => {
    expect(() => assertAgentWindowIsolated({ id: 1 }, [1])).toThrow(/refusing/);
  });

  it('allows the agent own hidden window', () => {
    expect(() =>
      assertAgentWindowIsolated({ id: 2, isVisible: () => false }, [1])
    ).not.toThrow();
  });

  it('allows a visible agent window — visibility is allowed, main-window ids are not', () => {
    expect(() => assertAgentWindowIsolated({ id: 2, isVisible: () => true }, [])).not.toThrow();
  });

  it('v2: ApplyAgent runs in a separate real-browser process — no Electron window, dedicated profile dir', () => {
    // C-Hybrid Phase 1: the CDP-attach attach lives in the driver module —
    // the marker follows the code; the agent itself still never touches Electron.
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');
    const driverSrc = readFileSync(
      join(__dirname, '..', 'src', 'main', 'drivers', 'cdp-driver.ts'),
      'utf8'
    );
    // B1: attach over CDP to the user's real browser instead of a
    // Playwright-hosted persistent context.
    expect(driverSrc).toContain('connectOverCDP');
    expect(src).toContain('chrome-profile');
    // no Electron BrowserWindow in either — isolation is structural
    expect(src).not.toMatch(/new BrowserWindow\(/);
    expect(src).not.toMatch(/BrowserWindow\.getAllWindows/);
    expect(driverSrc).not.toMatch(/new BrowserWindow\(/);
  });

  it('main index passes a persistent chrome-profile dir to the agent', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    expect(src).toContain('chrome-profile');
  });
});

describe('QA blocker 4 → v4 F1: mock mode is opt-in only (VPS is the default)', () => {
  it('fresh install — no env vars at all — is NOT mock (VPS default)', () => {
    expect(shouldUseMockJobPond({})).toBe(false);
  });

  it('explicit MOCK=1 turns mock on, even when a URL is also set', () => {
    expect(
      shouldUseMockJobPond({ JOBLY_JOBPOND_MOCK: '1', JOBLY_JOBPOND_URL: 'http://vps:8787' })
    ).toBe(true);
  });

  it('MOCK=0 is not mock', () => {
    expect(shouldUseMockJobPond({ JOBLY_JOBPOND_MOCK: '0' })).toBe(false);
  });

  it('a configured URL alone is not mock', () => {
    expect(shouldUseMockJobPond({ JOBLY_JOBPOND_URL: 'http://vps:8787' })).toBe(false);
  });

  it('main index does not overwrite JOBLY_JOBPOND_URL with the mock URL unconditionally', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    // the mock URL assignment must sit inside the mock-mode guard
    expect(src).toMatch(/if \(shouldUseMockJobPond\(process\.env\)\) \{[\s\S]*?JOBLY_JOBPOND_URL = mockPond\.url/);
  });
});

describe('v4 F1 regression: default resolution precedence', () => {
  it('fresh install (no env) resolves to the VPS URL, not the mock loopback', () => {
    expect(resolveJobPondUrl({})).toBe(JOBPOND_VPS_DEFAULT);
    expect(resolveJobPondUrl({})).not.toContain('127.0.0.1');
  });

  it('MOCK=1 resolves to the mock loopback', () => {
    expect(resolveJobPondUrl({ JOBLY_JOBPOND_MOCK: '1' })).toBe('http://127.0.0.1:8787');
  });
});

describe('QA blocker 3: offline mock apply flow', () => {
  it('fixture job URLs are loopback http, not unroutable fake domains', () => {
    const jobs = buildMockJobs(12345);
    for (const j of jobs) {
      expect(j.url).toMatch(/^http:\/\/127\.0\.0\.1:12345\/ats\//);
    }
  });

  it('serves a Greenhouse-style form per job from the mock server', async () => {
    const mock = await startMockJobPond();
    try {
      const jobs = buildMockJobs(Number(new URL(mock.url).port));
      const res = await fetch(`${mock.url}/ats/${jobs[0].id}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      // Greenhouse-style structured names the field mapper understands
      expect(html).toContain('job_application[first_name]');
      expect(html).toContain('job_application[email]');
      expect(html).toContain(MOCK_EXPERIENCE_QUESTION);
      expect(html).toContain('type="file"'); // resume upload field
      expect(html).toMatch(/<form[\s\S]*<\/form>/);
      expect(html).toContain('Submit Application');
      // search API still works
      const search = await fetch(`${mock.url}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keywords: ['engineer'] })
      });
      const data = (await search.json()) as { jobs: { id: string }[] };
      expect(data.jobs.length).toBeGreaterThan(0);
      // unknown job 404s
      expect((await fetch(`${mock.url}/ats/nope`)).status).toBe(404);
    } finally {
      await mock.close();
    }
  });

  it('form HTML maps onto the field-mapping heuristics end-to-end', () => {
    const html = mockAtsFormHtml({ title: 'Senior Software Engineer', company: 'Acme', location: 'Remote' });
    // the labels the SCRAPE_SCRIPT pairs with `label[for=...]`
    expect(html).toContain('<label for="first_name">First Name</label>');
    expect(html).toContain('<label for="last_name">Last Name</label>');
    expect(html).toContain('<label for="email">Email Address</label>');
    expect(html).toContain(`<label for="question_experience">${MOCK_EXPERIENCE_QUESTION}</label>`);
  });
});
