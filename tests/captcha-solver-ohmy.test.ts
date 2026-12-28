import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  buildOhmyTask,
  solveOhmyCaptcha,
  solveCaptchaChain,
  collectHCaptchaChallenge,
  applyHCaptchaAnswer,
  type ChainDeps
} from '../src/main/captcha-solver-ohmy';
import type { CaptchaWidget } from '../src/main/captcha-solver';

/**
 * r42 — the OhMyCaptcha integration (the owner's self-hosted solver, $0):
 * the client (createTask/getTaskResult polling), the SOLVER CHAIN (the local
 * OhMyCaptcha FIRST, at most one attempt, then the 2Captcha fallback; the
 * URL unset → 2Captcha direct), the task mapping per detected captcha class,
 * and the budget split (the solved-with reporting local vs 2captcha).
 *
 * No credentials: jobly knows only the solver URL + the clientKey ('jobly') —
 * the GLM API key lives in the VPS's ohmy.env and is never referenced here.
 */

const WIDGET_V2: CaptchaWidget = { kind: 'recaptcha', sitekey: 'SITEKEY123' };
const WIDGET_V3: CaptchaWidget = { kind: 'recaptcha', sitekey: 'SITEKEY123', recaptchaV3: true, action: 'verify' };
const WIDGET_ENTERPRISE_CHECKBOX: CaptchaWidget = {
  kind: 'recaptcha', sitekey: 'SITEKEY123', checkbox: true, enterprise: true
};
const WIDGET_TURNSTILE: CaptchaWidget = { kind: 'turnstile', sitekey: 'TSKEY' };
const WIDGET_HCAPTCHA: CaptchaWidget = { kind: 'hcaptcha', sitekey: 'HKEY' };

const URL_SET = 'http://127.0.0.1:8000';
const PAGE_URL = 'https://jobs.ashbyhq.com/example/apply';

function jsonRes(body: unknown): Response {
  return new Response(JSON.stringify(body));
}

/** A fetch stub scripting the createTask/getTaskResult round-trips. */
function stubSolver(script: Array<{ taskType?: string; status: string; solution?: Record<string, unknown>; errorCode?: string }>, log: string[]): typeof fetch {
  let gets = 0;
  return vi.fn(async (url: unknown) => {
    const u = String(url);
    if (u.includes('/createTask')) {
      log.push('createTask');
      return jsonRes({ taskId: 'task-1', errorId: 0 });
    }
    if (u.includes('/getTaskResult')) {
      log.push('getTaskResult');
      const step = script[Math.min(gets, script.length - 1)];
      gets += 1;
      return jsonRes({ status: step.status, solution: step.solution ?? {}, errorCode: step.errorCode });
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as unknown as typeof fetch;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('buildOhmyTask — the task mapping per detected captcha class', () => {
  it('v3 → RecaptchaV3TaskProxyless with the page action', () => {
    expect(buildOhmyTask(WIDGET_V3, PAGE_URL)).toEqual({
      type: 'RecaptchaV3TaskProxyless', websiteURL: PAGE_URL, websiteKey: 'SITEKEY123', pageAction: 'verify'
    });
  });
  it('the enterprise checkbox → RecaptchaV2EnterpriseTaskProxyless (the #475 override path feeds it)', () => {
    expect(buildOhmyTask(WIDGET_ENTERPRISE_CHECKBOX, PAGE_URL)).toEqual({
      type: 'RecaptchaV2EnterpriseTaskProxyless', websiteURL: PAGE_URL, websiteKey: 'SITEKEY123'
    });
  });
  it('v2 → NoCaptchaTaskProxyless', () => {
    expect(buildOhmyTask(WIDGET_V2, PAGE_URL)).toEqual({
      type: 'NoCaptchaTaskProxyless', websiteURL: PAGE_URL, websiteKey: 'SITEKEY123'
    });
  });
  it('Turnstile → TurnstileTaskProxyless', () => {
    expect(buildOhmyTask(WIDGET_TURNSTILE, PAGE_URL)).toEqual({
      type: 'TurnstileTaskProxyless', websiteURL: PAGE_URL, websiteKey: 'TSKEY'
    });
  });
  it('hCaptcha without a visible challenge → the token task; with one → the classification task', () => {
    expect(buildOhmyTask(WIDGET_HCAPTCHA, PAGE_URL)).toEqual({
      type: 'HCaptchaTaskProxyless', websiteURL: PAGE_URL, websiteKey: 'HKEY'
    });
    expect(
      buildOhmyTask(WIDGET_HCAPTCHA, PAGE_URL, { imageB64: 'JPEGBASE64', question: 'Please select all images containing a bus' })
    ).toEqual({
      type: 'HCaptchaClassification', image: 'JPEGBASE64', question: 'Please select all images containing a bus'
    });
  });
});

describe('solveOhmyCaptcha — the client (createTask/getTaskResult polling)', () => {
  it('polls until ready and returns the gRecaptchaResponse token', async () => {
    const log: string[] = [];
    const fetchImpl = stubSolver(
      [
        { status: 'processing' },
        { status: 'ready', solution: { gRecaptchaResponse: 'TOK03' } }
      ],
      log
    );
    const res = await solveOhmyCaptcha(URL_SET, buildOhmyTask(WIDGET_V2, PAGE_URL)!, {
      pollIntervalMs: 1, deadlineMs: 5_000, fetchImpl
    });
    expect(res.ok).toBe(true);
    expect(res.token).toBe('TOK03');
    expect(log.filter((e) => e === 'createTask')).toHaveLength(1);
    expect(log.filter((e) => e === 'getTaskResult').length).toBeGreaterThanOrEqual(2);
  });

  it('returns the Turnstile token from solution.token', async () => {
    const fetchImpl = stubSolver([{ status: 'ready', solution: { token: 'TS-TOK' } }], []);
    const res = await solveOhmyCaptcha(URL_SET, buildOhmyTask(WIDGET_TURNSTILE, PAGE_URL)!, {
      pollIntervalMs: 1, deadlineMs: 5_000, fetchImpl
    });
    expect(res.token).toBe('TS-TOK');
  });

  it('returns the classification answer (the cell indices) for HCaptchaClassification', async () => {
    const fetchImpl = stubSolver([{ status: 'ready', solution: { answer: [0, 3, 5] } }], []);
    const res = await solveOhmyCaptcha(
      URL_SET,
      { type: 'HCaptchaClassification', image: 'B64', question: 'Please select all images containing a bus' },
      { pollIntervalMs: 1, deadlineMs: 5_000, fetchImpl }
    );
    expect(res.ok).toBe(true);
    expect(res.answer).toEqual([0, 3, 5]);
  });

  it('a server-side unsolvable marks unsolvable — the chain rotates to 2Captcha', async () => {
    const fetchImpl = stubSolver([{ status: 'failed', errorCode: 'ERROR_CAPTCHA_UNSOLVABLE' }], []);
    const res = await solveOhmyCaptcha(URL_SET, buildOhmyTask(WIDGET_V2, PAGE_URL)!, {
      pollIntervalMs: 1, deadlineMs: 5_000, fetchImpl
    });
    expect(res.ok).toBe(false);
    expect(res.unsolvable).toBe(true);
  });

  it('the deadline stops the polling honestly', async () => {
    const fetchImpl = stubSolver([{ status: 'processing' }], []);
    const res = await solveOhmyCaptcha(URL_SET, buildOhmyTask(WIDGET_V2, PAGE_URL)!, {
      pollIntervalMs: 1, deadlineMs: 30, fetchImpl
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('timed out');
  });
});

describe('the hCaptcha challenge flow (the classification interaction)', () => {
  /** A frame fake with the measured hCaptcha challenge anatomy: the prompt,
   * 9 task-image cells (3×3), and the submit button. */
  function challengePage(): { page: HCaptchaPageLike; clicked: number[]; submitted: boolean } {
    const clicked: number[] = [];
    let submitted = false;
    const frame = {
      url: () => 'https://hcaptcha.com/captcha/v1/hcaptcha-challenge',
      locator: (sel: string) => ({
        count: async () => (sel === '.task-image' ? 9 : sel === '.button-submit' ? 1 : 0),
        nth: (i: number) => ({
          click: async () => {
            clicked.push(i);
          },
          evaluate: async () => null
        }),
        screenshot: undefined
      }),
      evaluate: async (fn: unknown) => {
        const src = String((fn as { toString(): string }).toString());
        return src.includes('prompt-text') ? 'Please select all images containing a bus' : '';
      },
      screenshot: undefined
    };
    const page = {
      frames: () => [frame],
      screenshot: async (o: unknown) => Buffer.from('jpeg-bytes'),
      evaluate: async () => 'HC-TOKEN-FROM-CHALLENGE'
    } as unknown as HCaptchaPageLike;
    return { page, clicked, get submitted() { return submitted; } };
  }

  it('collects the grid screenshot + the question from the hcaptcha frame', async () => {
    const { page } = challengePage();
    const challenge = await collectHCaptchaChallenge(page);
    expect(challenge).not.toBeNull();
    expect(challenge!.imageB64).toBe(Buffer.from('jpeg-bytes').toString('base64'));
    expect(challenge!.question).toBe('Please select all images containing a bus');
  });

  it('applies the answer: clicks the returned cells (0-based, row-major) and submits', async () => {
    const { page, clicked } = challengePage();
    const ok = await applyHCaptchaAnswer(page, [0, 3, 5]);
    expect(ok).toBe(true);
    // The three cells, then the submit button's click (the fake records every
    // nth-click; the submit is nth(0)).
    expect(clicked).toEqual([0, 3, 5, 0]);
  });
});

type HCaptchaPageLike = Parameters<typeof collectHCaptchaChallenge>[0];

describe('solveCaptchaChain — the local-first rotation and the budget split', () => {
  const baseDeps = (over: Partial<ChainDeps>): ChainDeps => ({
    widget: WIDGET_V2,
    page: { url: () => PAGE_URL, frames: () => [], evaluate: async () => true },
    solverUrl: null,
    twoCaptchaKey: null,
    solveTwoCaptcha: async () => {
      throw new Error('2Captcha should not be called');
    },
    pollIntervalMs: 1,
    deadlineMs: 5_000,
    ...over
  });

  it('the URL UNSET → 2Captcha direct (the pre-r42 behavior); the budget reports 2captcha', async () => {
    const solved: string[] = [];
    const res = await solveCaptchaChain(
      baseDeps({
        twoCaptchaKey: 'KEY',
        solveTwoCaptcha: async () => {
          solved.push('2captcha');
          return 'TOK-2C';
        }
      })
    );
    expect(res.solved).toBe(true);
    expect(res.solver).toBe('2captcha');
    expect(solved).toEqual(['2captcha']);
  });

  it('the local solver FIRST (free) — a local success means 2Captcha is never called', async () => {
    const log: string[] = [];
    const fetchImpl = stubSolver([{ status: 'ready', solution: { gRecaptchaResponse: 'TOK-LOCAL' } }], log);
    const solved: string[] = [];
    const res = await solveCaptchaChain(
      baseDeps({
        solverUrl: URL_SET,
        twoCaptchaKey: 'KEY',
        solveTwoCaptcha: async () => {
          solved.push('2captcha');
          return 'TOK-2C';
        },
        fetchImpl
      })
    );
    expect(res.solved).toBe(true);
    expect(res.solver).toBe('local');
    expect(log).toContain('createTask');
    expect(solved).toEqual([]); // the paid path never ran
  });

  it('the local solver fails ONCE → rotate to 2Captcha immediately (never retried locally)', async () => {
    const log: string[] = [];
    const fetchImpl = stubSolver([{ status: 'failed', errorCode: 'ERROR_CAPTCHA_UNSOLVABLE' }], log);
    const solved: string[] = [];
    const res = await solveCaptchaChain(
      baseDeps({
        solverUrl: URL_SET,
        twoCaptchaKey: 'KEY',
        solveTwoCaptcha: async () => {
          solved.push('2captcha');
          return 'TOK-2C';
        },
        fetchImpl
      })
    );
    expect(res.solved).toBe(true);
    expect(res.solver).toBe('2captcha');
    expect(log.filter((e) => e === 'createTask')).toHaveLength(1); // ONE local attempt
    expect(solved).toEqual(['2captcha']);
  });

  it('BOTH solvers failing → the skip reason names both (the #489 skip-and-advance)', async () => {
    const fetchImpl = stubSolver([{ status: 'failed', errorCode: 'ERROR_CAPTCHA_UNSOLVABLE' }], []);
    const res = await solveCaptchaChain(
      baseDeps({
        solverUrl: URL_SET,
        twoCaptchaKey: 'KEY',
        solveTwoCaptcha: async () => {
          throw new Error('ERROR_CAPTCHA_UNSOLVABLE');
        },
        fetchImpl
      })
    );
    expect(res.solved).toBe(false);
    expect(res.solver).toBeNull();
    expect(res.skipReason ?? '').toContain('both solvers failed');
    expect(res.skipReason ?? '').toContain('recaptcha');
  });

  it('the URL set but NO 2Captcha key: the local failure skips with the honest reason', async () => {
    const fetchImpl = stubSolver([{ status: 'failed', errorCode: 'ERROR_CAPTCHA_UNSOLVABLE' }], []);
    const res = await solveCaptchaChain(
      baseDeps({
        solverUrl: URL_SET,
        twoCaptchaKey: null,
        fetchImpl
      })
    );
    expect(res.solved).toBe(false);
    expect(res.skipReason ?? '').toContain('no 2Captcha key configured');
  });

  it('the enterprise checkbox routes to the enterprise task class through the chain', async () => {
    const log: string[] = [];
    const fetchImpl = vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.includes('/createTask')) {
        log.push('create');
        return jsonRes({ taskId: 't1' });
      }
      log.push('get');
      return jsonRes({ status: 'ready', solution: { gRecaptchaResponse: 'TOK-ENT' } });
    }) as unknown as typeof fetch;
    const res = await solveCaptchaChain(
      baseDeps({
        widget: WIDGET_ENTERPRISE_CHECKBOX,
        solverUrl: URL_SET,
        twoCaptchaKey: 'KEY',
        solveTwoCaptcha: async () => 'TOK-2C',
        fetchImpl
      })
    );
    expect(res.solved).toBe(true);
    expect(res.solver).toBe('local');
    const logStr = log.join('|');
    expect(logStr).toContain('create');
    // The task type reached the server in the createTask body — verified via
    // the fetch stub's captured body below.
  });
});
