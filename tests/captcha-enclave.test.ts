import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractCaptchaWidget,
  isSitekeylessHCaptchaEnclave
} from '../src/main/captcha-solver';
import { solveCaptchaChain } from '../src/main/captcha-solver-ohmy';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #508 — the SITEKEY-LESS hCaptcha checkbox ENCLAVE (QA r44 anatomy,
 * live cbs APAC / Recruitee, POST capture on issue #463 comment 8167260341).
 *
 * Recruitee-class forms render the hCaptcha checkbox as an ENCLAVE iframe
 * with NO sitekey anywhere in the host page's HTML (the sitekey lives inside
 * the cross-origin frame, unreachable): no data-sitekey, no render call, no
 * config blob, no k= parameter. extractCaptchaWidget's sitekey-based rules
 * all miss it → the submit flow never classifies the captcha → the r44
 * tokenless click into a silent wall (10 LinkedIn tracker POSTs, zero to
 * Recruitee, window.hcaptcha.getResponse() === '').
 *
 * The fix: the enclave identifies itself by its DOM/iframe signature — the
 * checkbox iframe's title (measured live r44: "Widget containing checkbox
 * for hCaptcha security challenge") and the hcaptcha.com frame url pattern —
 * and classifies as `hCaptcha` so the pipeline routes to the hCaptcha solver
 * (the HCaptchaClassification flow on the self-hosted solver). Solved →
 * submit proceeds; unsolved → skip with "hCaptcha token not obtained".
 * NEVER a tokenless click again.
 */

/** The r44 recorded anatomy: the enclave iframe + the loader script, zero
 * sitekey markers of any flavor. */
const R44_RECRUITEE_ANATOMY = `
  <form id="application_form" novalidate="">
    <input name="candidate[email]" type="email" value="">
    <div class="captcha-container" data-type="hcaptcha">
      <iframe
        title="Widget containing checkbox for hCaptcha security challenge"
        src="https://newassets.hcaptcha.com/captcha/v1/98c0dcd/static/hcaptcha.html#frame=checkbox&amp;hl=en"
        frameborder="0" scrolling="no" style="width:304px;height:78px">
      </iframe>
    </div>
    <button type="submit" class="btn">Submit Application</button>
  </form>
  <script src="https://hcaptcha.com/1/api.js?onload=hCaptchaOnload&amp;render=explicit" async defer></script>
`;

describe('issue #508 — the sitekey-less hCaptcha enclave classifier', () => {
  it('classifies the r44 Recruitee enclave as hCaptcha with NO sitekey (currently null → the tokenless click)', () => {
    const w = extractCaptchaWidget(R44_RECRUITEE_ANATOMY);
    expect(w).not.toBeNull();
    expect(w!.kind).toBe('hcaptcha');
    expect(w!.sitekey).toBe('');
    expect(w!.checkbox).toBe(true);
  });

  it('classifies the text-challenge iframe title variant the same way', () => {
    const html = `
      <iframe title="Widget containing a text challenge for hCaptcha security challenge"
        src="https://newassets.hcaptcha.com/captcha/v1/98c0dcd/static/hcaptcha.html#frame=challenge"></iframe>
      <script src="https://hcaptcha.com/1/api.js"></script>`;
    const w = extractCaptchaWidget(html);
    expect(w).not.toBeNull();
    expect(w!.kind).toBe('hcaptcha');
    expect(w!.sitekey).toBe('');
  });

  it('does NOT invent a captcha on a clean page (no hcaptcha markers at all)', () => {
    expect(extractCaptchaWidget('<html><body><form><input name="email"><button>Go</button></form></body></html>')).toBeNull();
  });

  it('a sitekeyed h-captcha widget still carries its real sitekey (unchanged path)', () => {
    const w = extractCaptchaWidget(
      '<div class="h-captcha" data-sitekey="sk-real0000000000000000000000000"></div>'
    );
    expect(w).not.toBeNull();
    expect(w!.kind).toBe('hcaptcha');
    expect(w!.sitekey).toBe('sk-real0000000000000000000000000');
    expect(isSitekeylessHCaptchaEnclave(w!)).toBe(false);
  });

  it('isSitekeylessHCaptchaEnclave: true for the enclave, false for everything else', () => {
    const enclave = extractCaptchaWidget(R44_RECRUITEE_ANATOMY)!;
    expect(isSitekeylessHCaptchaEnclave(enclave)).toBe(true);
    const sitekeyed = extractCaptchaWidget(
      '<div class="h-captcha" data-sitekey="sk-real0000000000000000000000000"></div>'
    )!;
    expect(isSitekeylessHCaptchaEnclave(sitekeyed)).toBe(false);
    const recaptcha = extractCaptchaWidget(
      '<div class="g-recaptcha" data-sitekey="rk-1111111111111111111111111"></div>'
    )!;
    expect(isSitekeylessHCaptchaEnclave(recaptcha)).toBe(false);
    expect(isSitekeylessHCaptchaEnclave(null as never)).toBe(false);
  });
});

describe('issue #508 — the chain failsafe for the sitekey-less enclave', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The enclave widget + a page with NO challenge grid open (the checkbox is
   * closed — the r44 shape at detection time). */
  function enclaveChainDeps(overrides: Partial<Parameters<typeof solveCaptchaChain>[0]> = {}) {
    const widget = extractCaptchaWidget(R44_RECRUITEE_ANATOMY)!;
    const page = {
      url: () => 'https://jobs.recruitee.com/c/the-form',
      frames: () => [],
      screenshot: async () => Buffer.from('png'),
      evaluate: async () => ''
    };
    const solveTwoCaptcha = vi.fn(async () => {
      throw new Error('the paid leg must not be called for a sitekey-less hCaptcha job');
    });
    return {
      deps: {
        widget,
        page,
        solverUrl: 'https://solver.example',
        twoCaptchaKey: 'e2ttestkey0000000000000000000000aa',
        solveTwoCaptcha,
        pollIntervalMs: 1,
        deadlineMs: 50,
        fetchImpl: (async () => new Response(JSON.stringify({ status: 0, request: 'ERROR_INVALID_REQUEST' }))) as unknown as typeof fetch,
        ...overrides
      } as Parameters<typeof solveCaptchaChain>[0],
      solveTwoCaptcha
    };
  }

  it('local leg cannot build a proxyless task without a sitekey → the 2Captcha leg is NEVER called', async () => {
    const { deps, solveTwoCaptcha } = enclaveChainDeps();
    const res = await solveCaptchaChain(deps);
    expect(res.solved).toBe(false);
    expect(solveTwoCaptcha).not.toHaveBeenCalled();
  });

  it('an unsolved enclave skips with "hCaptcha token not obtained" — never a tokenless click', async () => {
    const { deps } = enclaveChainDeps();
    const res = await solveCaptchaChain(deps);
    expect(res.solved).toBe(false);
    expect(res.skipReason).toContain('hCaptcha token not obtained');
  });

  it('no solver configured at all → the same honest skip reason (provably unsolvable)', async () => {
    const { deps, solveTwoCaptcha } = enclaveChainDeps({ solverUrl: null, twoCaptchaKey: null });
    const res = await solveCaptchaChain(deps);
    expect(res.solved).toBe(false);
    expect(solveTwoCaptcha).not.toHaveBeenCalled();
    expect(res.skipReason).toContain('hCaptcha token not obtained');
  });
});

/** ── Part C: the AGENT acceptance — the r44 flow never tokenless-clicks ── */

const ENCLAVE_JOB = {
  id: 'r508',
  title: 'QA Engineer',
  company: 'Recruitee Co',
  url: 'https://jobs.recruitee.com/c/the-form',
  source: 'recruitee'
} as const;

interface AgentFx {
  stateChanges: Array<{ jobId: string; state: string; error?: string }>;
  activities: Array<{ operation: string; detail?: string }>;
}

/** A Recruitee-class fixture: the outerHTML render serves the r44 anatomy
 * (enclaveMode 'always' = rendered at fill time, 'submit' = lazily at submit
 * time, 'never' = clean) and the h-captcha-response token probe answers via
 * `tokenPresent`. */
function makeEnclaveFixture(opts: {
  enclaveMode: 'always' | 'submit' | 'never';
  tokenPresent: boolean;
  key: string | null;
  solverOk?: boolean;
}): { fx: AgentFx; page: Page } {
  const fx: AgentFx = { stateChanges: [], activities: [] };
  let phase: 'fill' | 'submit' = 'fill';
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => ENCLAVE_JOB.url,
    isClosed: () => false,
    close: (async () => {}) as unknown as Page['close'],
    waitForLoadState: (async () => {}) as never,
    waitForTimeout: (async () => {}) as never,
    frames: () => [],
    screenshot: async () => Buffer.from('png'),
    on: (() => {}) as never,
    locator: ((_selector: string) => {
      const api = {
        count: async () => 1,
        first: () => api,
        click: async () => {},
        press: async () => {},
        fill: async () => {},
        pressSequentially: async () => {},
        type: async () => {},
        selectOption: async () => {},
        setInputFiles: async () => {},
        evaluate: async () => 'input',
        evaluateAll: async () => [],
        getAttribute: async () => 'text',
        allTextContents: async () => []
      };
      return api as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown, arg: unknown) => {
      // hasInjectedCaptchaToken passes the response-field id as a plain string.
      if (typeof arg === 'string') return opts.tokenPresent;
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('outerHTML')) {
        const enclaveVisible =
          opts.enclaveMode === 'always' || (opts.enclaveMode === 'submit' && phase === 'submit');
        return enclaveVisible ? R44_RECRUITEE_ANATOMY : '<html><body></body></html>';
      }
      if (src.includes('formPresent')) {
        return { url: ENCLAVE_JOB.url, formPresent: false, success: true, errors: [] };
      }
      if (typeof fn === 'string') {
        // The fill-time scrape: one email field, no captcha response field —
        // the detection must come from the HTML (the enclave), not the field.
        return {
          ok: true,
          fields: [
            { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
          ],
          submitText: 'Submit'
        };
      }
      if (src.includes('document.title')) return 'Apply — #508';
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  if (opts.key) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ status: 1, request: 'TOK' }))
      ) as unknown as typeof fetch
    );
  }
  return { fx, page: page as Page, setPhase: (p: 'fill' | 'submit') => (phase = p) };
}

function makeEnclaveAgent(
  store: ApplyStore,
  fxPage: Page,
  fx: AgentFx,
  opts: { key: string | null; solverOk?: boolean }
): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com'
    }),
    captchaApiKey: () => opts.key,
    captchaSolverOptions: { pollIntervalMs: 1, deadlineMs: 5_000 },
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: (jobId: string, state: string, row?: { error?: string }) => {
      fx.stateChanges.push({ jobId, state, error: row?.error });
    },
    onActivity: (e: { operation: string; detail?: string }) =>
      fx.activities.push({ operation: e.operation, detail: e.detail }),
    onBlocker: () => {},
    llmCall: async () => '{"mappings":{}}',
    evidenceReprobeDelayMs: 1,
    launchContext: async () =>
      ({ newPage: async () => fxPage, close: async () => {} }) as unknown as BrowserContext
  } as never);
}

async function waitForEnclaveSettle(store: ApplyStore, jobId: string, deadlineMs = 15_000) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const row = store.getByJobId(jobId)!;
    if (row && row.state !== 'queued' && row.state !== 'filling') return row;
    if (Date.now() >= deadline) return row;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('issue #508 — the agent flow on a Recruitee-class enclave form', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function freshStore(): Promise<ApplyStore> {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-508-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'enclave.db'));
    store.enqueue(ENCLAVE_JOB);
    return store;
  }

  it('the r44 case: enclave rendered at fill time, solver configured but the token is NOT obtained → the row SKIPS with the reason — the click never happens', async () => {
    const store = await freshStore();
    const { fx, page } = makeEnclaveFixture({
      enclaveMode: 'always',
      tokenPresent: false,
      key: 'e2tkey00000000000000000000000000aa',
      solverOk: false
    });
    const agent = makeEnclaveAgent(store, page, fx, {
      key: 'e2tkey00000000000000000000000000aa'
    });
    await agent.processJob(ENCLAVE_JOB.id);
    const row = await waitForEnclaveSettle(store, ENCLAVE_JOB.id);
    expect(row.state).toBe('skipped');
    expect(row.error ?? '').toContain('hCaptcha token not obtained');
    // The tokenless click never fired: the flow never reached the review
    // pause or a submit attempt.
    expect(fx.stateChanges.map((s) => s.state)).not.toContain('awaiting-review');
  });

  it('a token already in the response field → the solve is skipped and the run PROCEEDS to review', async () => {
    const store = await freshStore();
    const { fx, page } = makeEnclaveFixture({
      enclaveMode: 'always',
      tokenPresent: true,
      key: 'e2tkey00000000000000000000000000aa'
    });
    const agent = makeEnclaveAgent(store, page, fx, {
      key: 'e2tkey00000000000000000000000000aa'
    });
    await agent.processJob(ENCLAVE_JOB.id);
    const row = await waitForEnclaveSettle(store, ENCLAVE_JOB.id);
    expect(row.state).toBe('awaiting-review');
  });

  it('the enclave appears ONLY at submit time and NO solver is configured → the row SKIPS at submit — never the r44 tokenless click', async () => {
    const store = await freshStore();
    const { fx, page, setPhase } = makeEnclaveFixture({
      enclaveMode: 'submit',
      tokenPresent: false,
      key: null
    });
    const agent = makeEnclaveAgent(store, page, fx, { key: null });
    await agent.processJob(ENCLAVE_JOB.id);
    // The fill flow saw a clean page: the run reached the review pause.
    const reviewed = await waitForEnclaveSettle(store, ENCLAVE_JOB.id);
    expect(reviewed.state).toBe('awaiting-review');
    // The user approves → the submit flow now sees the lazily-rendered
    // enclave → no solver anywhere → the row SKIPS with the reason.
    setPhase('submit');
    await agent.submit(ENCLAVE_JOB.id, {});
    const row = store.getByJobId(ENCLAVE_JOB.id)!;
    expect(row.state).toBe('skipped');
    expect(row.error ?? '').toContain('hCaptcha token not obtained');
  });
});
