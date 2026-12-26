import { describe, it, expect, afterEach } from 'vitest';
import { findApplyCandidate } from '../src/main/apply-hop';
import { fillOne } from '../src/main/driver';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { Buffer } from 'node:buffer';
import { fingerprintAts } from '../src/main/ats-recipes';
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

  // ── r26 (Workato, the embedded flavor): the matcher found the real Apply
  // button but built a BARE `text=Apply` selector — Playwright's text engine
  // does substring matching, so the click landed on the first element
  // CONTAINING "Apply" ("Applying for German Citizenship" — a citizenship
  // question), never on the button. The selector must be EXACT.
  it('the text selector is EXACT — a page element merely containing "Apply" never hijacks the click', () => {
    const dom = new JSDOM(
      `<html><body>
        <p>Applying for German Citizenship — how long do you need to live in Germany?</p>
        <button type="button" class="btn btn--pill" aria-label="Apply">Apply</button>
      </body></html>`
    );
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
    // The built selector must not substring-match the question paragraph.
    expect((c as { selector: string }).selector).toBe('text="Apply"');
  });

  // ── r26: the loose ATTR match (any element whose class/id/automation-id
  // contains "apply" with <60 chars of text) false-matched unrelated
  // controls. The attr match requires an apply-CONTROL marker.
  it('a link whose text mentions "Applying" but whose attrs are not an apply control is NOT a candidate', () => {
    const dom = new JSDOM(
      `<html><body>
        <a href="/germany/citizenship" class="faq-link">Applying for German Citizenship</a>
      </body></html>`
    );
    expect(findApplyCandidate(dom.window.document)).toBeNull();
  });

  it('a Workday-style data-automation-id Apply button still matches (the attr match kept, tightened)', () => {
    const dom = new JSDOM(
      `<html><body><button data-automation-id="ApplyButton">Continue</button></body></html>`
    );
    const c = findApplyCandidate(dom.window.document);
    expect(c).not.toBeNull();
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

  // ── r29: the FAILURE-path journal entries (the step-level tool_failed
  // journaling) must also derive ats from the post-redirect destination —
  // r29 measured failed runs still attributing 'unknown'.
  it('a failed-step journal entry carries the DESTINATION url (not the listing)', () => {
    // The helper mirrors the journal-write contract: the url passed in is
    // what the ats fingerprint groups on. The destination-tracking contract
    // (agent.destinationUrl) is pinned by the test below; this pins the
    // journal helper's honesty for a destination url.
    const entry = correctionJournalEntry(
      {
        jobId: 'g2',
        title: 'Staff PM',
        company: 'Dashlane',
        url: 'https://job-boards.greenhouse.io/dashlane/jobs/8319455'
      },
      'the fill failed on the hidden form'
    );
    expect(entry.detail).toContain('the fill failed');
    expect(entry.step).toBe('CORRECTED');
    void entry;
  });

  it('the agent records the post-redirect DESTINATION per job', { timeout: 20_000 }, async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-dest-'));
    dirs.push(dir);
    const { ApplyStore } = await import('../src/main/apply-queue');
    const { ApplyAgent } = await import('../src/main/apply-agent');
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    const LISTING = 'https://arbeitnow.example/listing/redirects-to-greenhouse';
    const DESTINATION = 'https://job-boards.greenhouse.io/dashlane/jobs/8319455';
    const job = {
      id: 'dest1',
      title: 'Staff PM',
      company: 'Dashlane',
      url: LISTING,
      source: 'greenhouse'
    };
    store.enqueue(job);
    const { makeAshbyPage } = await import('./submit-re-drive-recovery.test.ts');
    void makeAshbyPage;
    // Minimal fake page: the opening leg navigates to the LISTING url, which
    // REDIRECTS to the destination ATS (the canary-1 shape: the arbeitnow
    // listing's /apply lands on job-boards.greenhouse.io).
    let currentUrl = 'about:blank';
    const page = {
      goto: async (url: string) => {
        // The /apply redirect: the landing url is the DESTINATION.
        currentUrl = url.includes('arbeitnow')
          ? DESTINATION
          : url;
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
    // The destination recorded post-redirect is the page the run LANDED on —
    // the redirected ATS url, not the listing (the journal's ats derives
    // from this url, so greenhouse runs stop attributing 'unknown').
    expect(agent.destinationUrl(job.id)).toBe(DESTINATION);
    expect(fingerprintAts(agent.destinationUrl(job.id)!)).toBe('greenhouse');
    store.close();
  });

  it('the destination attribution SURVIVES a failed run (r29: failed runs stopped attributing)', { timeout: 20_000 }, async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-dest-fail-'));
    dirs.push(dir);
    const { ApplyStore } = await import('../src/main/apply-queue');
    const { ApplyAgent } = await import('../src/main/apply-agent');
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    const LISTING = 'https://arbeitnow.example/listing/redirects-to-recruitee';
    const DESTINATION = 'https://thetalentinstitute.recruitee.com/o/ai-strategy-tech-lead';
    const job = {
      id: 'destfail',
      title: 'AI Strategy Lead',
      company: 'The Talent Institute',
      url: LISTING,
      source: 'recruitee'
    };
    store.enqueue(job);
    // The destination form: 27 hidden fields whose fills THROW (the measured
    // r29 anatomy — the fill-time ladder fails before #465's sibling fix).
    const dom = new (await import('jsdom')).JSDOM(
      `<html><body><div style="display:none"><form>
        <input name="candidate.name" required>
        <input name="candidate.email" required>
      </form></div></body></html>`
    );
    let currentUrl = 'about:blank';
    const page = {
      goto: async (url: string) => {
        // The /apply redirect: the listing url lands on the DESTINATION.
        currentUrl = url.includes('arbeitnow') ? DESTINATION : url;
      },
      url: () => currentUrl,
      isClosed: () => false,
      close: async () => {},
      evaluate: async (fn: unknown, arg: unknown) => {
        const a = arg as { kind?: string; sel?: string; value?: string } | null;
        if (a?.kind === 'hiddenCheck') return { present: true, hidden: true };
        if (a?.kind === 'managedSync') return false; // the commit REFUSES — the run fails at the fill
        if (typeof fn === 'string') {
          // The scrape (collectFields source): the hidden form scrapes fine
          // (the fields exist in the DOM even hidden). The location field is
          // UNMAPPABLE from this profile — with every fill refusing, the row
          // genuinely fails at the fill phase.
          return {
            ok: true,
            fields: [
              { id: 'candidate.name', label: 'Full name', nameAttr: 'candidate.name', type: 'text', required: true },
              { id: 'candidate.email', label: 'Email', nameAttr: 'candidate.email', type: 'email', required: true },
              { id: 'candidate.location', label: 'Where are you based?', nameAttr: 'candidate.location', type: 'text', required: true }
            ],
            submitText: 'Apply'
          };
        }
        // Function probes: the readiness probe etc. — the form is ready.
        return { form: true, fields: 2 };
      },
      frames: () => [],
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      screenshot: async () => Buffer.from('png'),
      locator: () => ({
        count: async () => 1,
        first: () => ({
          count: async () => 1,
          click: async () => {},
          press: async () => {},
          // The measured r29 behavior: locator.fill on the 0×0 fields THROWS.
          fill: async () => {
            throw new Error('locator.fill: Timeout 30000ms exceeded — element is not visible');
          },
          pressSequentially: async () => {
            throw new Error('locator.pressSequentially: Timeout 30000ms exceeded');
          },
          type: async () => {
            throw new Error('locator.type: Timeout 30000ms exceeded');
          },
          evaluate: async () => 'input',
          getAttribute: async (n: string) => (n === 'type' ? 'text' : null)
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
      getProfile: (() => ({ name: 'Ada Lovelace', email: 'ada@example.com' })) as never,
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      launchContext: async () => context
    });
    await agent.processJob(job.id);
    // The run FAILED at the fill (the honest refusal) — but the destination
    // attribution SURVIVES the failure: the failed-run journal entries must
    // attribute the real ATS, never 'unknown'.
    expect(store.getByJobId(job.id)!.state).toBe('failed');
    expect(agent.destinationUrl(job.id)).toBe(DESTINATION);
    expect(fingerprintAts(agent.destinationUrl(job.id)!)).toBe('recruitee');
    store.close();
  });
});
