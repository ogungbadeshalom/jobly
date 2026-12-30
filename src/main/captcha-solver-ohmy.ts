/**
 * r42 — the OhMyCaptcha solver client (self-hosted, $0) + the SOLVER CHAIN.
 *
 * OhMyCaptcha is the owner's self-hosted captcha solver (a GLM vision model
 * on their VPS) with a YesCaptcha-style API: POST /createTask {clientKey,
 * task} → taskId; POST /getTaskResult {clientKey, taskId} → poll until
 * status === 'ready'; the solution lives in `solution` (the per-type field:
 * gRecaptchaResponse | token | answer). Reference:
 * github.com/ogungbadeshalom/ohmycaptcha. The GLM API key lives in the VPS's
 * ohmy.env — jobly only knows the solver URL + the clientKey ('jobly').
 *
 * THE SOLVER CHAIN (the owner's budget rule): the LOCAL solver FIRST (free)
 * → if it fails or reports unsolvable → the 2Captcha account (the existing
 * paid path) → both failing is the #489 skip-and-advance. The local solver
 * is attempted AT MOST ONCE per captcha — never retried, rotate immediately.
 *
 * The config: JOBLY_CAPTCHA_SOLVER_URL (the owner's VPS address). Unset →
 * the local solver is skipped entirely and 2Captcha runs directly (the
 * pre-r42 behavior).
 */

import type { CaptchaWidget } from './captcha-solver';
import { injectCaptchaToken } from './captcha-solver';

/** Minimal page surface the hCaptcha challenge flow needs. */
export interface HCaptchaPage {
  frames: () => Array<{
    url: () => string;
    locator: (sel: string) => {
      count: () => Promise<number>;
      nth: (i: number) => {
        click: () => Promise<void>;
        evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
      };
      screenshot?: (o?: unknown) => Promise<Buffer>;
    };
    $eval?: unknown;
    evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
    screenshot?: (o?: unknown) => Promise<Buffer>;
  }>;
  screenshot: (o?: unknown) => Promise<Buffer>;
}

export interface OhmyTask {
  type: string;
  websiteURL?: string;
  websiteKey?: string;
  pageAction?: string;
  image?: string;
  question?: string;
}

/** Map the detected widget to the OhMyCaptcha task object. The enterprise
 * checkbox (the #475/#492 Ashby case) uses the RecaptchaV2Enterprise class —
 * the token comes back in solution.gRecaptchaResponse like plain v2. */
export function buildOhmyTask(widget: CaptchaWidget, pageUrl: string, challenge?: { imageB64: string; question: string } | null): OhmyTask | null {
  if (widget.kind === 'hcaptcha') {
    // A visible challenge → the CLASSIFICATION flow (the screenshot grid) —
    // it needs NO sitekey, so it is also the ONLY buildable task for the
    // sitekey-less enclave (#508). No visible challenge → the token task,
    // which REQUIRES a sitekey: without one the job is unbuildable (the
    // #508 enclave) — return null so the local leg is skipped honestly.
    if (challenge) {
      return { type: 'HCaptchaClassification', image: challenge.imageB64, question: challenge.question };
    }
    if (!widget.sitekey.trim()) return null;
    return { type: 'HCaptchaTaskProxyless', websiteURL: pageUrl, websiteKey: widget.sitekey };
  }
  if (widget.kind === 'turnstile') {
    return { type: 'TurnstileTaskProxyless', websiteURL: pageUrl, websiteKey: widget.sitekey };
  }
  if (widget.kind === 'recaptcha') {
    if (widget.recaptchaV3) {
      return {
        type: 'RecaptchaV3TaskProxyless',
        websiteURL: pageUrl,
        websiteKey: widget.sitekey,
        pageAction: widget.action?.trim() || 'verify'
      };
    }
    if (widget.checkbox && widget.enterprise) {
      return { type: 'RecaptchaV2EnterpriseTaskProxyless', websiteURL: pageUrl, websiteKey: widget.sitekey };
    }
    return { type: 'NoCaptchaTaskProxyless', websiteURL: pageUrl, websiteKey: widget.sitekey };
  }
  return null;
}

/** Where the solved token lives per task type (the solution field table). */
function solutionToken(type: string, solution: Record<string, unknown>): string | null {
  if (type === 'TurnstileTaskProxyless' || type === 'TurnstileTaskProxylessM1') {
    const t = solution.token;
    return typeof t === 'string' && t.length > 0 ? t : null;
  }
  if (type === 'HCaptchaClassification') {
    // answer = the list of cell indices to click (0-based, row-major) — the
    // CALLER clicks them; no token yet.
    return null;
  }
  const t = solution.gRecaptchaResponse;
  return typeof t === 'string' && t.length > 0 ? t : null;
}

export interface OhmySolveResult {
  ok: boolean;
  /** The solved token (the token tasks) or the clicked-answer flow completed. */
  token: string | null;
  /** 'unsolvable' when the server reported the captcha can't be solved; the
   * other failures carry their message. */
  error: string | null;
  unsolvable: boolean;
  /** The classification answer (the cell indices) for the click flow. */
  answer?: number[];
}

/** The OhMyCaptcha clientKey: JOBLY_CAPTCHA_CLIENT_KEY (the owner's ohmy.env
 * CLIENT_KEY value, set on the client side) — canary r40: the hardcoded
 * 'jobly' literal was rejected by the VPS (ERROR_KEY_DOES_NOT_EXIST —
 * measured live: the VPS validates against its ohmy.env CLIENT_KEY). */
function ohmyClientKey(): string {
  return process.env.JOBLY_CAPTCHA_CLIENT_KEY?.trim() || 'jobly';
}

/** POST /createTask → taskId. */
async function createTask(solverUrl: string, task: OhmyTask, fetchImpl: typeof fetch): Promise<string> {
  const res = await fetchImpl(`${solverUrl}/createTask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientKey: ohmyClientKey(), task })
  });
  const body = (await res.json()) as { taskId?: string; errorId?: number; errorCode?: string };
  if (!body.taskId) {
    throw new Error(`OhMyCaptcha createTask failed: ${body.errorCode ?? 'no taskId'}`);
  }
  return body.taskId;
}

/** POST /getTaskResult once. */
async function getTaskResult(
  solverUrl: string,
  taskId: string,
  fetchImpl: typeof fetch
): Promise<{ status: string; solution: Record<string, unknown>; error: string | null }> {
  const res = await fetchImpl(`${solverUrl}/getTaskResult`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientKey: ohmyClientKey(), taskId })
  });
  const body = (await res.json()) as {
    status?: string;
    solution?: Record<string, unknown>;
    errorId?: number;
    errorCode?: string;
  };
  return {
    status: body.status ?? 'processing',
    solution: body.solution ?? {},
    error: body.errorCode ?? null
  };
}

/**
 * Solve ONE captcha via OhMyCaptcha: createTask → poll getTaskResult
 * (every `pollIntervalMs`, default 5s) until status === 'ready' or the
 * deadline. Returns the token (the token tasks) or the classification
 * answer (HCaptchaClassification). A server-side unsolvable →
 * { ok: false, unsolvable: true }; the transport/poll failures →
 * { ok: false, error }.
 */
export async function solveOhmyCaptcha(
  solverUrl: string,
  task: OhmyTask,
  opts: { pollIntervalMs?: number; deadlineMs?: number; fetchImpl?: typeof fetch } = {}
): Promise<OhmySolveResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const deadline = Date.now() + (opts.deadlineMs ?? 180_000);
  const interval = opts.pollIntervalMs ?? 5_000;
  try {
    const taskId = await createTask(solverUrl, task, fetchImpl);
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, interval));
      const r = await getTaskResult(solverUrl, taskId, fetchImpl);
      if (r.status === 'ready') {
        if (task.type === 'HCaptchaClassification') {
          const answer = (r.solution.answer ?? r.solution.objects) as unknown;
          if (Array.isArray(answer) && answer.length > 0) {
            return { ok: true, token: null, error: null, unsolvable: false, answer: answer.map(Number) };
          }
          return { ok: false, token: null, error: null, unsolvable: true };
        }
        const token = solutionToken(task.type, r.solution);
        if (token) return { ok: true, token, error: null, unsolvable: false };
        return { ok: false, token: null, error: null, unsolvable: true };
      }
      if (r.error && r.error !== 'CAPTCHA_NOT_READY') {
        const unsolvable = /UNSOLVABLE/i.test(r.error);
        return { ok: false, token: null, error: r.error, unsolvable };
      }
    }
    return { ok: false, token: null, error: 'OhMyCaptcha solve timed out before the deadline', unsolvable: false };
  } catch (err) {
    return { ok: false, token: null, error: String((err as Error).message ?? err), unsolvable: false };
  }
}

/** ── The hCaptcha challenge interaction (the classification flow) ──────── */

/** Collect the visible hCaptcha challenge: the grid screenshot (base64 JPEG)
 * + the question text. Null when no challenge grid is present on any frame. */
export async function collectHCaptchaChallenge(page: HCaptchaPage): Promise<{ imageB64: string; question: string } | null> {
  for (const frame of page.frames()) {
    if (!frame.url().includes('hcaptcha.com')) continue;
    const grid = frame.locator('.task-image');
    const count = await grid.count().catch(() => 0);
    if (count === 0) continue;
    const challengeView = frame.locator('.challenge-view');
    let imageB64 = '';
    if (challengeView.screenshot) {
      const shot = await challengeView.screenshot({ type: 'jpeg' }).catch(() => null);
      if (shot) imageB64 = shot.toString('base64');
    } else if (page.screenshot) {
      const shot = await page.screenshot({ type: 'jpeg' }).catch(() => null);
      if (shot) imageB64 = shot.toString('base64');
    }
    if (!imageB64) return null;
    const question = String(
      (await frame
        .evaluate(
          `(() => { const el = document.querySelector('.prompt-text'); return el ? el.textContent : ''; })()`,
          null
        )
        .catch(() => '')) ?? ''
    );
    return { imageB64, question: question.trim() || 'Please select all matching images' };
  }
  return null;
}

/** Apply the classification answer: click the returned cells (0-based,
 * row-major over .task-image), then the challenge's submit button. Returns
 * true when every cell click landed. */
export async function applyHCaptchaAnswer(page: HCaptchaPage, answer: number[]): Promise<boolean> {
  for (const frame of page.frames()) {
    if (!frame.url().includes('hcaptcha.com')) continue;
    const grid = frame.locator('.task-image');
    const count = await grid.count().catch(() => 0);
    if (count === 0) continue;
    for (const idx of answer) {
      if (idx < 0 || idx >= count) return false;
      await grid.nth(idx).click();
    }
    const submit = frame.locator('.button-submit');
    if ((await submit.count().catch(() => 0)) > 0) {
      await submit.nth(0).click();
    }
    return true;
  }
  return false;
}

/** ── THE SOLVER CHAIN ───────────────────────────────────────────────────── */

export type ChainSolver = 'local' | '2captcha';

export interface ChainResult {
  solved: boolean;
  solver: ChainSolver | null;
  /** The skip reason when BOTH solvers failed (the #489 skip-and-advance). */
  skipReason: string | null;
  error?: string | null;
}

export interface ChainDeps {
  /** The detected widget (the class drives the task mapping). */
  widget: CaptchaWidget;
  /** The page the captcha lives on (the injection + the hCaptcha flow). */
  page: {
    url: () => string;
    frames: () => unknown[];
    screenshot?: (o?: unknown) => Promise<Buffer>;
    evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
    locator?: unknown;
  };
  /** The self-hosted solver URL. Null/unset → the local leg is skipped. */
  solverUrl: string | null;
  /** The 2Captcha key. Null → the paid leg is skipped. */
  twoCaptchaKey: string | null;
  /** The 2Captcha solve call (the existing paid path, captcha-solver.ts). */
  solveTwoCaptcha: () => Promise<string>;
  /** The tuning (the tests pass small values). */
  pollIntervalMs?: number;
  deadlineMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * THE SOLVER CHAIN: the local OhMyCaptcha (free, at most ONE attempt) →
 * the 2Captcha account (the paid fallback) → both failing is the caller's
 * skip-and-advance. The solved token is INJECTED here (the same injection
 * point as the pre-chain 2Captcha path: the token → the page's response
 * field) and reported with the solver that produced it (the budget split).
 */
export async function solveCaptchaChain(deps: ChainDeps): Promise<ChainResult> {
  const { widget, page, solverUrl, twoCaptchaKey } = deps;
  const pageUrl = page.url();
  const classLabel =
    widget.kind === 'recaptcha'
      ? widget.checkbox && widget.enterprise
        ? 'recaptcha enterprise checkbox'
        : widget.recaptchaV3
          ? 'recaptcha v3 score-based'
          : widget.enterprise
            ? 'recaptcha enterprise'
            : 'recaptcha'
      : widget.kind;

  // ── Leg 1: the LOCAL OhMyCaptcha (free) — at most one attempt. ──
  if (solverUrl) {
    let challenge: { imageB64: string; question: string } | null = null;
    if (widget.kind === 'hcaptcha') {
      challenge = await collectHCaptchaChallenge(page as unknown as HCaptchaPage);
    }
    const task = buildOhmyTask(widget, pageUrl, challenge);
    if (task) {
      const local = await solveOhmyCaptcha(solverUrl, task, {
        pollIntervalMs: deps.pollIntervalMs,
        deadlineMs: deps.deadlineMs,
        fetchImpl: deps.fetchImpl
      });
      if (local.ok) {
        let token = local.token;
        if (task.type === 'HCaptchaClassification' && local.answer) {
          const clicked = await applyHCaptchaAnswer(page as unknown as HCaptchaPage, local.answer);
          if (!clicked) {
            return {
              solved: false,
              solver: null,
              skipReason: `${classLabel} — the local solver's answer could not be applied to the challenge`,
              error: 'the challenge cells were not found'
            };
          }
          // The hCaptcha token lands in the response field after the
          // challenge submits — read it back through the same injector seam.
          const extracted = (await page.evaluate(
            `(() => { const el = document.querySelector('[name="h-captcha-response"]'); return el ? el.value : ''; })()`,
            null
          )) as unknown;
          token = typeof extracted === 'string' && extracted.length > 0 ? extracted : null;
        }
        if (token) {
          const injected = await injectCaptchaToken(page as never, widget.kind, token);
          if (injected) {
            return { solved: true, solver: 'local', skipReason: null, token };
          }
          return {
            solved: false,
            solver: null,
            skipReason: `${classLabel} — solver unsolvable, 1× confirmed (the local solver's token was obtained but the injection refused)`,
            error: 'the injection refused'
          };
        }
      }
      // The local leg failed — rotate to 2Captcha immediately (never retry
      // the local solver).
    }
  }

  // ── Leg 2: the 2Captcha account (the paid fallback). ──
  // Issue #508: the sitekey-less hCaptcha enclave CANNOT build a 2Captcha
  // job (the hcaptcha method requires a sitekey) — never burn the paid leg
  // on an unbuildable job. Both solvers being unable to produce a token for
  // the enclave is the #508 failsafe: skip with "hCaptcha token not
  // obtained" — NEVER a tokenless click.
  if (widget.kind === 'hcaptcha' && !widget.sitekey.trim()) {
    return {
      solved: false,
      solver: null,
      skipReason: `hCaptcha token not obtained — sitekey-less enclave (${classLabel}); the local solver produced no token${solverUrl ? '' : ' and no local solver URL is configured'} and the 2Captcha hCaptcha job is unbuildable without a sitekey`,
      error: null
    };
  }
  if (twoCaptchaKey) {
    try {
      const token = await deps.solveTwoCaptcha();
      const injected = token ? await injectCaptchaToken(page as never, widget.kind, token) : false;
      if (token && injected) {
        return { solved: true, solver: '2captcha', skipReason: null, token };
      }
      return {
        solved: false,
        solver: null,
        skipReason: `${classLabel} — solver unsolvable, both solvers failed (2Captcha${token ? '\u2019s token injection refused' : ' failed or is unconfigured'})`,
        error: null
      };
    } catch (err) {
      return {
        solved: false,
        solver: null,
        skipReason: `${classLabel} — solver unsolvable, both solvers failed (2Captcha: ${String((err as Error).message ?? err)})`,
        error: null
      };
    }
  }

  // ── Both legs unavailable/failed. ──
  return {
    solved: false,
    solver: null,
    skipReason: solverUrl
      ? `${classLabel} — solver unsolvable, both solvers failed (the local solver returned no usable token; no 2Captcha key configured)`
      : `${classLabel} — solver unsolvable: no 2Captcha key configured and no local solver URL`,
    error: null
  };
}
