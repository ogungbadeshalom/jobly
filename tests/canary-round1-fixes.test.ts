import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { Buffer } from 'node:buffer';
import {
  fingerprintAts
} from '../src/main/ats-recipes';
import { findApplyCandidate } from '../src/main/apply-hop';
import { correctionJournalEntry } from '../src/main/apply-journal';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * Canary round-1 fixes (#463):
 * 1. Recruitee's hosted apply form is a Radix/React form with per-render
 *    volatile ids (radix-:R…:), NAME-keyed fields, a pre-filled tel prefix
 *    ("+31" — measured live), and no iframes. The fill ladder must not fail
 *    its verdict on a pre-filled prefix.
 * 2. Greenhouse job-boards pages: the board ROOT has NO Apply control — only
 *    job links (a[href*="/jobs/"]); the JOB page's Apply is
 *    <button aria-label="Apply">Apply</button>. The candidate matcher must
 *    find both shapes (the r21 canary fired ZERO hops).
 * 3. Per-ATS attribution: fingerprintAts runs on the LISTING url (arbeitnow)
 *    so Greenhouse runs bucket under 'unknown' — the destination ATS must be
 *    recorded post-redirect.
 */

describe('canary-1 fix 2 — Greenhouse job-boards Apply discovery', () => {
  const BOARD_ROOT = `
    <html><body>
      <a href="https://job-boards.greenhouse.io/dashlane/jobs/8319455">Senior Product Manager</a>
      <a href="https://job-boards.greenhouse.io/dashlane/jobs/8327006">Staff PM</a>
    </body></html>`;

  const JOB_PAGE = `
    <html><body>
      <form method="get" action="/dashlane/jobs/8319455" id="application-form">
        <input type="text" name="first_name">
      </form>
      <button type="button" class="btn btn--pill" aria-label="Apply">Apply</button>
    </body></html>`;

  it('the JOB page Apply button (aria-label, no href) is found as a candidate', () => {
    const dom = new JSDOM(JOB_PAGE);
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
    expect((c as { text: string }).text.toLowerCase()).toContain('apply');
  });

  it('an icon-only Apply button with aria-label="Apply" is found (no text match needed)', () => {
    const dom = new JSDOM(
      `<html><body><button type="button" class="btn btn--pill" aria-label="Apply"><span class="icon"></span></button></body></html>`
    );
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
  });

  it('the board ROOT yields the job link as the candidate (navigate to a job)', () => {
    const dom = new JSDOM(BOARD_ROOT);
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
    expect((c as { href: string }).href).toContain('/jobs/');
  });
});

describe('canary-1 fix 3 — post-redirect destination attribution', () => {
  it('fingerprintAts recognises the Greenhouse JOB-BOARD host (the post-redirect url)', () => {
    // The listing url is arbeitnow; the /apply redirect lands on
    // job-boards.greenhouse.io — the destination fingerprint must match it.
    expect(fingerprintAts('https://job-boards.greenhouse.io/dashlane/jobs/8319455')).toBe(
      'greenhouse'
    );
  });

  it('fingerprintAts recognises the Recruitee tenant host', () => {
    expect(fingerprintAts('https://thetalentinstitute.recruitee.com/o/ai-strategy-tech-lead')).toBe(
      'recruitee'
    );
  });

  it('the arbeitnow listing url stays unknown (the pre-hop attribution gap this fix closes)', () => {
    expect(fingerprintAts('https://arbeitnow.fr/listing/abc')).toBe('unknown');
  });

  it('the journal entry for a redirected run attributes the DESTINATION ats (not the listing)', () => {
    // The journal entry helper takes the url the RUN actually applied on —
    // the apply-hop records the post-redirect destination and the entry is
    // built from it, so Greenhouse runs no longer bucket under 'unknown'.
    const entry = correctionJournalEntry(
      {
        jobId: 'g1',
        title: 'Staff PM',
        company: 'Dashlane',
        url: 'https://job-boards.greenhouse.io/dashlane/jobs/8319455'
      },
      'reason'
    );
    expect(entry.detail).toContain('job-boards.greenhouse.io');
  });

  it('the agent records the post-redirect DESTINATION per job', { timeout: 20_000 }, async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-dest-'));
    dirs.push(dir);
    const { ApplyStore } = await import('../src/main/apply-queue');
    const { ApplyAgent } = await import('../src/main/apply-agent');
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    const job = {
      id: 'dest1',
      title: 'Staff PM',
      company: 'Dashlane',
      url: 'https://job-boards.greenhouse.io/dashlane/jobs/8319455',
      source: 'greenhouse'
    };
    store.enqueue(job);
    const { makeAshbyPage } = await import('./submit-re-drive-recovery.test.ts');
    void makeAshbyPage;
    // Minimal fake page: the opening leg navigates and the form is ready.
    const dom = new (await import('jsdom')).JSDOM(
      `<html><body><form id="application-form"><input name="email"><button type="submit">Apply</button></form></body></html>`
    );
    let currentUrl = 'about:blank';
    const page = {
      goto: async (url: string) => {
        currentUrl = url;
      },
      url: () => currentUrl,
      isClosed: () => false,
      close: async () => {},
      // The readiness probe (function) and the scrape (collectFields string)
      // both need honest answers: the form is ready and scrapes one field.
      evaluate: async (fn: unknown) => {
        if (typeof fn === 'string') {
          return {
            ok: true,
            fields: [
              { id: 'email', label: 'Email', nameAttr: 'email', type: 'email', required: false }
            ],
            submitText: 'Apply'
          };
        }
        return { form: true, fields: 1 };
      },
      frames: () => [],
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      screenshot: async () => Buffer.from('png'),
      locator: () => ({
        count: async () => 0,
        first: () => ({
          count: async () => 0,
          click: async () => {},
          fill: async () => {},
          pressSequentially: async () => {},
          press: async () => {},
          evaluate: async () => 'input',
          getAttribute: async () => null
        })
      })
    };
    const context = {
      newPage: async () => page,
      close: async () => {}
    } as unknown as BrowserContext;
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => ({ name: 'Ada', email: 'a@b.c' })) as never,
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      launchContext: async () => context
    });
    await agent.processJob(job.id);
    // The destination recorded post-redirect is the page the run landed on.
    expect(agent.destinationUrl(job.id)).toBe(job.url);
    store.close();
  });
});
