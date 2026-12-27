import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { registerCaptchaSecret } from '../src/main/captcha-solver';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #297 — auto-solve flow in the agent:
 * - key configured + solve succeeds → no blocker, token injected, run continues
 * - no key / solve failure / no extractable widget → NO blocker, NO pause:
 *   the flow continues automatically (owner directive, r17 round — the
 *   submission either passes an invisible recaptcha or the row fails with
 *   the real site error; the captcha-detected line stays in the job log)
 * - key never appears in activity details (redaction hard rule)
 */

const KEY = 'e2ctestkey0000000000000000000000aa';

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-captcha-flow-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

const emailField = () => ({ id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email' });
const CAPTCHA_HTML = '<div class="g-recaptcha" data-sitekey="rk1"></div>';

interface Fx {
  page: Page;
  fills: { id: string; value: string }[];
  evals: string[];
  blockers: Array<{ kind: string; message: string }>;
  activities: Array<{ operation: string; detail?: string }>;
}

function makeFixture(html: string): Fx {
  const fills: { id: string; value: string }[] = [];
  const evals: string[] = [];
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
          fills.push({ id: _selector, value: v });
        },
        click: async () => {},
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
        // html-string fallback below must NOT answer this probe (a truthy
        // junk response reads as "token present" and suppresses the skip).
        return false;
      }
      if (typeof fn === 'string') {
        return { ok: true, fields: [emailField()].map((f) => ({ ...f, required: false })), submitText: 'Submit' };
      }
      evals.push(String((fn as { toString(): string }).toString()) + JSON.stringify(arg ?? ''));
      return html;
    }) as unknown as Page['evaluate']
  };
  return {
    page: page as Page,
    fills,
    evals,
    blockers: [],
    activities: []
  };
}

function makeAgent(store: ApplyStore, fx: Fx, extra: Record<string, unknown> = {}): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'A', lastName: 'B', email: 'a@b.c'
    }),
    captchaApiKey: () => KEY,
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onActivity: (e: { operation: string; detail?: string }) =>
      fx.activities.push({ operation: e.operation, detail: e.detail }),
    onBlocker: (_jobId: string, b: { kind: string; message: string }) =>
      fx.blockers.push({ kind: b.kind, message: b.message }),
    llmCall: async () => '{"mappings":{}}',
    launchContext: async () => ({ newPage: async () => fx.page, close: async () => {} } as unknown as BrowserContext),
    ...extra
  } as never);
}

async function waitForBlocker(fx: Fx): Promise<void> {
  for (let i = 0; i < 100 && fx.blockers.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('issue #297 — auto-solve flow', () => {
  it('with a key and a successful solve: injects the token, NO blocker', async () => {
    registerCaptchaSecret(KEY);
    const store = await tmpStore();
    store.enqueue(JOB);
    const fx = makeFixture(CAPTCHA_HTML);
    let submitCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        submitCalls += 1;
        if (String(submitCalls) === '1') {
          return new Response(JSON.stringify({ status: 1, request: 'req1' }));
        }
        return new Response(JSON.stringify({ status: 1, request: 'TOKAUTO' }));
      }) as unknown as typeof fetch
    );
    const agent = makeAgent(store, fx, {
      captchaSolverOptions: { pollIntervalMs: 1, deadlineMs: 5_000 }
    });
    await agent.processJob(JOB.id);
    expect(fx.blockers).toHaveLength(0);
    // Token was injected into the page (best-effort script ran).
    expect(fx.evals.some((e) => e.includes('g-recaptcha-response'))).toBe(true);
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    store.close();
  });

  it('with no key configured: NO blocker — the row SKIPS with the reason (the owner skip decision, r42)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const fx = makeFixture(CAPTCHA_HTML);
    const agent = makeAgent(store, fx, { captchaApiKey: () => null });
    await agent.processJob(JOB.id);
    expect(fx.blockers).toHaveLength(0);
    // Telemetry stays: the captcha-skip line is in the job log.
    expect(fx.activities.some((a) => /captcha/i.test(a.operation))).toBe(true);
    // The owner skip decision: unsolvable → the row skips (never needs-you,
    // never failed), the reason recorded.
    expect(store.getByJobId(JOB.id)!.state).toBe('skipped');
    expect(store.getByJobId(JOB.id)!.error ?? '').toContain('unsolvable');
    store.close();
  });

  it('with a key but a failed solve: NO blocker — the row SKIPS with the reason (the owner skip decision, r42)', async () => {
    registerCaptchaSecret(KEY);
    const store = await tmpStore();
    store.enqueue(JOB);
    const fx = makeFixture(CAPTCHA_HTML);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ status: 0, request: 'ERROR_BAD_KEY' }))) as unknown as typeof fetch
    );
    const agent = makeAgent(store, fx, {
      captchaSolverOptions: { pollIntervalMs: 1, deadlineMs: 5_000 }
    });
    await agent.processJob(JOB.id);
    expect(fx.blockers).toHaveLength(0);
    // The key never leaks anywhere.
    expect(JSON.stringify(fx.blockers) + JSON.stringify(fx.activities)).not.toContain(KEY);
    expect(store.getByJobId(JOB.id)!.state).toBe('skipped');
    expect(store.getByJobId(JOB.id)!.error ?? '').toContain('unsolvable');
    store.close();
  });

  it('the key never appears in activity details', async () => {
    registerCaptchaSecret(KEY);
    const store = await tmpStore();
    store.enqueue(JOB);
    const fx = makeFixture(CAPTCHA_HTML);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ status: 0, request: 'ERROR_NO_BALANCE' }))) as unknown as typeof fetch
    );
    const agent = makeAgent(store, fx, {
      captchaSolverOptions: { pollIntervalMs: 1, deadlineMs: 5_000 }
    });
    await agent.processJob(JOB.id);
    expect(JSON.stringify(fx.activities)).not.toContain(KEY);
    store.close();
  });
});
