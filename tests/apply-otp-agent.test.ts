import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { OTP_TIMEOUT_MESSAGE, pollForOtp } from '../src/main/apply-otp';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #123 — OTP + CAPTCHA blockers wired into the ApplyAgent:
 * - OTP field detected → send-code clicked → inbox polled → code filled.
 * - OTP timeout → pauseForBlocker('otp-timeout') with the user-facing message.
 * - CAPTCHA detected → pauseForBlocker('captcha').
 * - Blocker resume via continueJob releases the paused run.
 * Privacy: the code/email content never lands in activity details.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-otp-agent-'));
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

interface AgentFixture {
  agent: ApplyAgent;
  page: Page;
  filled: { id: string; value: string }[];
  html: string;
  clickedTexts: string[];
  activities: Array<{ operation: string; detail?: string }>;
  blockers: Array<{ jobId: string; kind: string; message: string }>;
}

/**
 * Fake page whose scrape result is controllable. `fields` simulates
 * collectFields output; `html` is what document.documentElement.outerHTML
 * returns (CAPTCHA detection probes it).
 */
function makeFixture(fields: Array<{ id: string; label: string; nameAttr: string; type: string }>, html: string): AgentFixture {
  const filled: { id: string; value: string }[] = [];
  const clickedTexts: string[] = [];
  const activities: Array<{ operation: string; detail?: string }> = [];
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    waitForLoadState: (async () => {}) as never,
    waitForTimeout: (async () => {}) as never,
    frames: () => [],
    screenshot: async () => Buffer.from('png'),
    locator: ((_selector: string) => {
      const el = {
        count: async () => 1,
        first: () => el,
        fill: async (v: string) => {
          filled.push({ id: _selector, value: v });
        },
        pressSequentially: async (v: string) => {
          filled.push({ id: _selector, value: v });
        },
        click: async () => {
          clickedTexts.push(_selector);
        },
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {},
        allTextContents: async () => []
      };
      return el as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown, arg: unknown) => {
      if (typeof arg === 'string') {
        // hasInjectedCaptchaToken — the response-field probe (the field id as
        // a plain string arg). No token sits in this fixture's field; the
        // html fallback must not answer this probe truthy.
        return false;
      }
      // collectFields scraped via stringified source; everything else gets html
      if (typeof fn === 'string') {
        return {
          ok: true,
          fields: fields.map((f) => ({ ...f, required: false })),
          submitText: 'Submit'
        };
      }
      return html;
    }) as unknown as Page['evaluate']
  };
  const ctx = { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
  const store = null as unknown as ApplyStore; // set by caller
  void store;
  const blockers: Array<{ jobId: string; kind: string; message: string }> = [];
  const agent = null as unknown as ApplyAgent; // replaced below
  void agent;
  return { agent: undefined as unknown as ApplyAgent, page: page as Page, filled, clickedTexts, activities, blockers, html };
}

function makeAgent(store: ApplyStore, fx: AgentFixture, extra: Record<string, unknown> = {}): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onActivity: (e: { operation: string; detail?: string }) =>
      fx.activities.push({ operation: e.operation, detail: e.detail }),
    onBlocker: (jobId: string, b: { kind: string; message: string }) =>
      fx.blockers.push({ jobId, kind: b.kind, message: b.message }),
    // Tier 2 must never hit the real LLM in tests.
    llmCall: async () => '{"mappings":{}}',
    launchContext: async () => ({ newPage: async () => fx.page, close: async () => {} } as unknown as BrowserContext),
    ...extra
  } as never);
}

async function enqueue(store: ApplyStore): Promise<void> {
  store.enqueue(JOB);
}

/** A profile-mappable field so the run always fills something (otherwise the
 * agent legitimately fails with "could not fill any fields"). */
const emailField = () => ({ id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email' });

describe('issue #123 — OTP blocker wiring in ApplyAgent', () => {
  it('detects the OTP field, polls the inbox and fills the code', async () => {
    const store = await tmpStore();
    await enqueue(store);
    const otpField = { id: 'verification_code', label: 'Verification code', nameAttr: 'verification_code', type: 'text' };
    const fx = makeFixture([otpField], '<form></form>');
    const agent = makeAgent(store, fx, {
      fetchOtpMessages: async () => [
        {
          uid: 1,
          from: 'noreply@greenhouse.io',
          subject: 'Your verification code',
          date: new Date().toISOString(),
          body: 'Your code is 445566'
        }
      ],
      otpTimeoutMs: 500
    });
    await agent.processJob(JOB.id);
    // The code (445566) was filled into the OTP field — and nothing else
    // blocked the run from reaching awaiting-review.
    expect(fx.filled.some((f) => f.value === '445566')).toBe(true);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    // Privacy: the email body/subject never appears in activity details.
    const serialized = JSON.stringify(fx.activities);
    expect(serialized).not.toContain('Your code is');
    expect(serialized).not.toContain('Your verification code');
    store.close();
  });

  it('pauses with the user-facing message on OTP timeout, resumes on continueJob', async () => {
    const store = await tmpStore();
    await enqueue(store);
    const otpField = { id: 'otp', label: 'OTP', nameAttr: 'otp', type: 'text' };
    const fx = makeFixture([emailField(), otpField], '<form></form>');
    const agent = makeAgent(store, fx, {
      fetchOtpMessages: async () => [],
      otpTimeoutMs: 30
    });
    const done = agent.processJob(JOB.id);
    // Wait for the blocker, then release.
    for (let i = 0; i < 100 && fx.blockers.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(fx.blockers).toHaveLength(1);
    expect(fx.blockers[0].kind).toBe('otp-timeout');
    expect(fx.blockers[0].message).toBe(OTP_TIMEOUT_MESSAGE);
    agent.continueJob(JOB.id);
    await done;
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    store.close();
  });

  it('does not poll when no OTP field exists', async () => {
    const store = await tmpStore();
    await enqueue(store);
    const fx = makeFixture([emailField()], '<form></form>');
    let polls = 0;
    const agent = makeAgent(store, fx, {
      fetchOtpMessages: async () => {
        polls += 1;
        return [];
      }
    });
    await agent.processJob(JOB.id);
    expect(polls).toBe(0);
    expect(fx.blockers).toHaveLength(0);
    store.close();
  });
});

describe('issue #123 — CAPTCHA wiring in ApplyAgent (r17: no blocking modal)', () => {
  it('logs captcha detection when page HTML contains a captcha widget — NO blocker; the row SKIPS (the owner skip decision, r42)', async () => {
    const store = await tmpStore();
    await enqueue(store);
    const fx = makeFixture(
      [emailField()],
      '<div class="g-recaptcha" data-sitekey="abc"></div>'
    );
    const agent = makeAgent(store, fx);
    await agent.processJob(JOB.id);
    expect(fx.blockers).toHaveLength(0);
    expect(fx.activities.some((a) => /captcha/i.test(a.operation))).toBe(true);
    // The owner skip decision: unsolvable (no solver key) → the row skips
    // with the reason — the run advances, nothing parks.
    expect(store.getByJobId(JOB.id)!.state).toBe('skipped');
    expect(store.getByJobId(JOB.id)!.error ?? '').toContain('unsolvable');
    store.close();
  });

  it('logs captcha detection when a captcha response FIELD is scraped (iCIMS h-captcha textarea) — NO blocker', async () => {
    const store = await tmpStore();
    await enqueue(store);
    const fx = makeFixture(
      [
        emailField(),
        { id: 'h-captcha-response', label: '', nameAttr: 'h-captcha-response', type: 'textarea' }
      ],
      '<form></form>'
    );
    const agent = makeAgent(store, fx);
    await agent.processJob(JOB.id);
    expect(fx.blockers).toHaveLength(0);
    expect(fx.activities.some((a) => /captcha/i.test(a.operation))).toBe(true);
    store.close();
  });

  it('no captcha pause on a clean form', async () => {
    const store = await tmpStore();
    await enqueue(store);
    const fx = makeFixture([emailField()], '<form><input name="email"></form>');
    const agent = makeAgent(store, fx);
    await agent.processJob(JOB.id);
    expect(fx.blockers).toHaveLength(0);
    store.close();
  });
});

describe('issue #123 — pollForOtp default options sanity', () => {
  it('is importable and exports the right shape (production wiring seam)', () => {
    expect(typeof pollForOtp).toBe('function');
  });
});
