// B1 (final v2 blockers): the agent attaches to the user's REAL browser over
// CDP instead of letting Playwright host a profile. We spawn chrome.exe (or
// msedge fallback) ourselves with a minimal flag set — a random loopback
// --remote-debugging-port, a --user-data-dir snapshot of the user's Chrome
// profile, --no-first-run — and then chromium.connectOverCDP to it. No
// --enable-automation, no viewport emulation: the browser is the user's own,
// at its own window size, so the automation fingerprint stays minimal.
// DPAPI-encrypted cookies from a copied profile may not decrypt in the copied
// dir — a re-login on protected sites is an accepted tradeoff (snapshot
// semantics).
import type { BrowserContext } from 'playwright-core';
import { execSync } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { solveCaptchaChain } from './captcha-solver-ohmy';
import { tailorResume } from './resume-tailor';
import { buildDocx } from './resume-docx';
import path from 'node:path';
import type { Driver, DriverPage } from './driver';
import {
  scrapeFields,
  fillOne,
  clickSubmit,
  attachResume,
  dismissConsentWall,
  clickApplyCandidate,
  clickContinueCandidate,
  findApplyCandidateOnPage,
  findContinueCandidateOnPage,
  POST_SUBMIT_EVIDENCE_SCRIPT,
  submitEvidenceVerdict,
  formatSubmitPosts,
  preSubmitVerify,
  REQUIRED_EMPTY_SCRIPT
} from './driver';
import {
  FormField,
  ProfileData,
  mapForm,
  greenhouseLabel,
  unansweredRequiredFields,
  formatUnansweredRequired
} from './field-mapping';
import type { ProfileRegistry } from './profile-registry';
import { classifyQuestion, draftAnswers, isSignatureField } from './answer-draft';
import { computeFillCoverage, type FillCoverage } from './apply-analytics';
import { ApplyStore, ReviewPayload, ApplicationRow, AnswerSourceEntry } from './apply-queue';
import { assertHttpUrl } from '../jobpond/client.js';
import type { ActivityType } from './agent-activity';

/**
 * Apply-er v2 agent: attaches to a real Chrome window (full-size, dedicated
 * profile snapshot) over CDP to open the job's application page, scrape the
 * form, fill what it can, and pause for user review before anything is
 * submitted.
 *
 * Anti-bot honesty (PR-G, owner-approved 2026-12-21): input realism (jittered
 * mouse/typing pacing) and one automation-flag mitigation
 * (--disable-blink-features=AutomationControlled). Still NOT a stealth
 * product: real Chrome, real fingerprint, user-visible behavior. Noted in
 * README.
 */

/** Installed-Chrome candidates, in probe order. */
export const CHROME_EXE_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe')
];
/** Edge fallback candidates (same Chromium engine, ships with Windows). */
export const EDGE_EXE_CANDIDATES = [
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
];

/**
 * Input-leak guard: the user reported keystrokes landing in OTHER apps while
 * the agent filled fields. That can only come from OS-level/global input
 * injection, never from page-scoped Playwright handles. All agent input MUST
 * go through locator.fill / selectOption / setInputFiles / page.evaluate on
 * the Page the agent opened itself (connectOverCDP context) — CDP dispatches
 * input events inside the browser process and cannot reach other windows.
 * These patterns are the APIs that would reintroduce a foreground-window
 * leak; scanForGlobalInputInjection is asserted against src/main in tests.
 */
export const FORBIDDEN_INPUT_PATTERNS: RegExp[] = [
  /\bkeyboard\s*\.\s*(type|press|insertText|pressSequentially|down|up)\s*\(/i,
  /\bInput\s*\.\s*(dispatchKeyEvent|insertText)\s*\(/i,
  /\bwebContents\s*\.\s*sendInputEvent\s*\(/i,
  /require\s*\(\s*['"](robotjs|nut-js)['"]\s*\)/,
  /from\s+['"](robotjs|nut-js)['"]/,
  /\bSendInput\s*\(/,
  // Member access required so the pattern literal itself doesn't self-match
  // when the scanner scans src/main (apply-agent.ts is a src/main file).
  /\bglobalKeyboard\s*\.\s*\w+\s*\(/
];

/** Scan source files for forbidden global-input APIs. Overridable content
 * map exists for tests; production callers pass only file paths. */
export function scanForGlobalInputInjection(
  files: string[],
  contentOverrides?: Record<string, string>
): { file: string; pattern: RegExp; match: string }[] {
  const offenders: { file: string; pattern: RegExp; match: string }[] = [];
  for (const file of files) {
    const content = contentOverrides?.[file] ?? (() => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return '';
      }
    })();
    for (const pattern of FORBIDDEN_INPUT_PATTERNS) {
      const match = content.match(pattern);
      if (match) offenders.push({ file, pattern, match: match[0] });
    }
  }
  return offenders;
}

/** Return the first candidate that exists on disk, or null. */
export function findBrowserExecutable(
  exists: (p: string) => boolean = (p) => !!p && fs.existsSync(p)
): string | null {
  for (const p of [...CHROME_EXE_CANDIDATES, ...EDGE_EXE_CANDIDATES]) {
    if (p && exists(p)) return p;
  }
  return null;
}

/** Human-readable browser name for the chat status line. */
export function browserLabelFor(exePath: string): string {
  return exePath.toLowerCase().includes('msedge') ? 'Edge' : 'Chrome';
}

/**
 * Minimal launch flags. Deliberately NO --enable-automation (that flag flips
 * navigator.webdriver and the "Chrome is being controlled" infobar), no
 * --window-size / viewport emulation — the real window opens at its default
 * size.
 *
 * Issue #150: the browser is VISIBLE by default (the user-confirmed design —
 * "Apply browser = REAL CHROME, visible"; this also un-breaks the
 * "Show apply browser window while applying" settings toggle, which was
 * stored by the UI but never read by the launcher). `showBrowser` defaults to
 * true; --start-maximized makes the visible window a real full-size window
 * without viewport emulation.
 */
export function buildCdpLaunchArgs(
  port: number,
  userDataDir: string,
  opts: { showBrowser?: boolean } = {}
): string[] {
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    // Issue (user directive, v0.3.8): the spawned Chrome must open DIRECTLY
    // to the designated apply-profile window — never activate/restore the
    // user's default-profile window as a side effect. Pinning
    // --profile-directory to the snapshot's own Default profile inside our
    // dedicated --user-data-dir guarantees a separate browser process from
    // the user's running Chrome (their session uses a different
    // user-data-dir, so no process-singleton handoff happens).
    '--profile-directory=Default',
    '--no-first-run',
    '--no-default-browser-check',
    // PR-G (owner-approved): the single automation-flag mitigation. Hides the
    // navigator.webdriver blink signal. Still NOT a stealth product.
    '--disable-blink-features=AutomationControlled'
  ];
  if (opts.showBrowser !== false) args.push('--start-maximized');
  return args;
}

/**
 * B1 (final v2 blockers): recognize the profile-lock failure mode. When the
 * user's own Chrome (or a stale jobly instance) holds the user-data-dir, the
 * spawned browser exits immediately with "Opening in existing browser
 * session" (or "profile ... already in use") instead of opening the debug
 * socket. Detect it so the launcher can retry with a fresh dir rather than
 * burning the full 15s endpoint timeout and failing the launch.
 */
export function isExistingSessionFailure(message: string): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  return (
    m.includes('existing browser session') ||
    m.includes('already in use') ||
    (m.includes('profile') && m.includes('in use'))
  );
}

/**
 * B1: the fallback user-data-dir for the retry path — a fresh subdirectory
 * under the agent's own chrome-profile dir (never the same path, never the
 * user's live default profile). The DPAPI snapshot is skipped here: when the
 * snapshot dir is locked, a clean dedicated dir is the reliable option.
 */
export function cdpLaunchFallbackDir(primaryDir: string): string {
  return path.join(primaryDir, 'session-' + Date.now().toString(36));
}

/** Bind an ephemeral loopback port and hand it back for the CDP endpoint. */
export function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

/**
 * Copy the user's Chrome profile into the agent's user-data-dir as a
 * SNAPSHOT: Local State (prefs, some key material metadata) + Default (the
 * profile dir: cookies, login data, preferences). Skips fat caches. Returns
 * false when the source does not exist or the copy fails — callers fall back
 * to a fresh dir. DPAPI-encrypted cookies may not decrypt in the new dir;
 * that means a possible re-login, not a crash.
 */
export function copyProfileSnapshot(srcDir: string, destDir: string): boolean {
  try {
    if (!fs.existsSync(srcDir)) return false;
    fs.mkdirSync(destDir, { recursive: true });
    // Local State lives at the profile root
    try {
      fs.copyFileSync(path.join(srcDir, 'Local State'), path.join(destDir, 'Local State'));
      // Issue #340 (defect A): Chrome restores its saved window placement from
      // Local State — a snapshot taken while the user's Chrome was minimized
      // makes the spawned window come up IsIconic ("no Chrome pops up"),
      // beating --start-maximized. Strip it so the spawn is always visible.
      const lsPath = path.join(destDir, 'Local State');
      const ls = JSON.parse(fs.readFileSync(lsPath, 'utf8')) as Record<string, unknown>;
      if (ls && typeof ls === 'object' && 'window_placement' in ls) {
        delete ls.window_placement;
        fs.writeFileSync(lsPath, JSON.stringify(ls));
      }
    } catch {
      // prefs are best-effort; a missing Local State still yields a working dir
    }
    const srcDefault = path.join(srcDir, 'Default');
    if (fs.existsSync(srcDefault)) {
      const destDefault = path.join(destDir, 'Default');
      fs.mkdirSync(destDefault, { recursive: true });
      for (const entry of fs.readdirSync(srcDefault, { withFileTypes: true })) {
        if (!entry.isFile()) continue; // skip subdirs (Cache, Code Cache, GPUCache…)
        if (/cache/i.test(entry.name)) continue;
        // B1: never copy Singleton* lock files — a running Chrome holds them,
        // and a copied lock makes the snapshot dir look occupied, producing
        // exactly the "Opening in existing browser session" failure.
        if (/^singleton/i.test(entry.name)) continue;
        try {
          fs.copyFileSync(path.join(srcDefault, entry.name), path.join(destDefault, entry.name));
        } catch {
          // locked file (Chrome running) — snapshot continues without it
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Poll the CDP endpoint's /json/version until it answers (the spawned browser
 * takes a moment to open the debug socket) or the deadline passes.
 */
export async function waitForCdpEndpoint(endpoint: string, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${endpoint.replace(/\/+$/, '')}/json/version`, {
        signal: AbortSignal.timeout(1500)
      });
      if (res.ok) return true;
    } catch {
      // not up yet — retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

/**
 * QA blocker #2 (main-window hijack), retained for the state machine's
 * history and tests: in v2 the agent runs in a separate Chromium process, so
 * it is structurally impossible for it to host a page in an Electron main
 * window — there is no Electron window at all. The guard is kept as an
 * assertion the shell can still call; it throws only if handed a window id,
 * which cannot happen in the Playwright path.
 */
export function assertAgentWindowIsolated(
  win: { id?: number; isVisible?: () => boolean } | null,
  forbiddenWindowIds: number[]
): void {
  if (win && win.id !== undefined && forbiddenWindowIds.includes(win.id)) {
    throw new Error(
      `apply agent attempted to use window ${win.id} which is a main app window — refusing`
    );
  }
  // null/no id = the Playwright-owned process: trivially isolated.
}

// ─── C-Hybrid Phase 1: page operations moved to src/main/driver.ts ──────────
// scrapeFields / dismissConsentWall / clickApplyCandidate /
// findApplyCandidateOnPage / fillOne / attachResume / clickSubmit are now
// driver-agnostic functions over the DriverPage surface, exported from
// './driver' (imported at the top of this file). Re-exported so the public
// surface — and every suite importing them from apply-agent — stays intact.
export {
  scrapeFields,
  dismissConsentWall,
  clickApplyCandidate,
  clickContinueCandidate,
  findApplyCandidateOnPage,
  findContinueCandidateOnPage,
  fillOne,
  attachResume,
  clickSubmit
};

/**
 * PR-A §3 kill-order step 2–3: after the DB STOP transaction commits, tear
 * the spawned browser down — graceful CDP close first (≤5s), then a
 * tree-kill fallback that catches crash-handler children a polite close
 * misses. Exported so the shell's stop path (index.ts) can run it after
 * agent.close().
 */
export async function killApplyBrowser(agent: ApplyAgent, chromePid?: number): Promise<void> {
  try {
    // Graceful CDP close, bounded at 5s — a hung close must not out-wait the
    // tree-kill fallback below.
    await Promise.race([
      agent.close(),
      new Promise((r) => setTimeout(r, 5000))
    ]);
  } catch {
    // fall through to the hard kill
  }
  if (chromePid) {
    try {
      execSync(`taskkill /PID ${chromePid} /T /F`, { stdio: 'ignore' });
    } catch {
      // already dead — taskkill exits non-zero when no such process exists
    }
  }
}

/** Small delay between fills so the typing looks human (user spec: fast but realistic). */
const FIELD_DELAY_MS = 100;

/**
 * Issue #432 (e2e-qa r16): the review gate's form screenshot. A PNG capture
 * can fail on real pages (r16's review showed an empty .apply-screenshot —
 * nothing on the review panel identified what the blank required fields
 * asked). Retry as JPEG before giving up; null means the review renders
 * fields-only. Never throws — the screenshot is evidence, not a gate.
 */
export async function captureReviewScreenshot(page: DriverPage): Promise<string | null> {
  const png = await page
    .screenshot({ type: 'png' })
    .then((buf) => `data:image/png;base64,${buf.toString('base64')}`)
    .catch(() => null);
  if (png) return png;
  return await page
    .screenshot({ type: 'jpeg' })
    .then((buf) => `data:image/jpeg;base64,${buf.toString('base64')}`)
    .catch(() => null);
}

/**
 * v12 QA blocker D1: per-navigation deadline. On an auth wall (LinkedIn) the
 * goto can hang indefinitely; without a deadline the row sits in `filling`
 * forever and the recovery sweep keeps resurrecting it. Exported for tests.
 */
export const DEFAULT_NAVIGATION_TIMEOUT_MS = 60_000;

/**
 * Issue #295: the whole OPENING leg (browser launch + first navigation) runs
 * under this deadline. The #295 hang was launchOverCdp/connectOverCDP never
 * settling — page.goto's own timeout never fired because the launch itself
 * was stuck, the singleFlight guard stayed held, and every retry rejected
 * with "another apply operation is already in flight". On expiry the row
 * fails with the guide's promised copy and the guard releases.
 */
export const DEFAULT_OPENING_DEADLINE_MS = DEFAULT_NAVIGATION_TIMEOUT_MS;

/** Internal: the OPENING leg lost its deadline race (issue #295). */
class OpeningDeadlineError extends Error {
  constructor() {
    super('opening deadline exceeded');
    this.name = 'OpeningDeadlineError';
  }
}

/** True when the error is singleFlight's "another apply operation in flight"
 * rejection (issue #295) — callers surface it on the row instead of swallowing. */
export function isBusyInFlightError(message: string): boolean {
  return /another apply operation is already in flight/.test(message ?? '');
}

/**
 * Issue #295: race `p` against a deadline. The deadline promise is cleared
 * (unref'd) when p wins so a hanging p's timer never holds the process.
 */
function withDeadline<T>(
  p: Promise<T>,
  ms: number,
  onDeadline: () => OpeningDeadlineError
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onDeadline()), ms);
    timer.unref?.();
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer)) as Promise<T>;
}

/** CSS ident/string escape usable in Node (CSS.escape is a browser-only global). */
function cssEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
}

// ─── TIER 2 + CACHE + TIER 3 (final architecture) ──────────────────────────

import {
  buildValueAllowlist,
  makeLlmCall,
  parseClosedVocab,
  isForbiddenField,
  closedVocabPrompt,
  stripFence,
  type ClosedVocabAction
} from './llm-mapper';
import { resolveLocateModel, resolveFitGateThreshold } from './config';
import { LocateCache } from './locate-cache';
import { FieldMappingCache, fieldCacheKey } from './mapping-cache';
// Playbook-coverage slice 2: the Greenhouse schema-first pre-pass.
import {
  greenhouseSchemaRequest,
  parseGreenhouseSchema,
  planFromSchema,
  type RawGreenhouseSchema
} from './greenhouse-schema';
import { conflictingSavedAnswer } from './answer-draft';
// Playbook-coverage slice 3: captchas as first-class plan inputs.
import { CAPTCHA_PLAN_MESSAGE } from './captcha-plan';
import { fingerprintAts, applyRecipe } from './ats-recipes';
import { resolveField, isCoverLetterField } from './ats-resolver';
import { waitForFormReady, userFacingFormFailure } from './form-readiness';
import { friendlyFailure } from './friendly-failure';
import { FailureBreaker, BREAKER_MESSAGE } from './apply-run';
import type { ApplyScheduler } from './apply-scheduler';
import { LICENSE_REQUIRED_MESSAGE } from './license';
import { driftSweep, fillWithReadback, type LadderState } from './dom-readback';
// C-Hybrid Phase 1: CDP-attach driver extracted (refactor, zero behavior
// change). The agent acts on the browser ONLY through the Driver interface;
// the launch mechanics below re-export the extracted modules so the public
// surface (and every suite importing from apply-agent) stays intact.
import {
  createCdpDriver,
  launchForProfile,
  ProfileInUseError,
  persistSessionForProfile,
  listLiveTargets
} from './drivers/cdp-driver';
import type { CdpDriver } from './drivers/cdp-driver';
import { createDriver } from './driver';
import {
  findApplyCandidate,
  MAX_APPLY_HOPS,
  nextApplyHopAction,
  detectIframeSwitch,
  extendDeadlineAfterContinue,
  boardApplyRebuild,
  isBoardBounce
} from './apply-hop';
import {
  detectCaptchaField,
  detectCaptchaInHtml,
  detectOtpField,
  pollForOtp
} from './apply-otp';
import {
  ATS_CAPTCHA_CLASS_OVERRIDES,
  extractCaptchaWidget,
  hasInjectedCaptchaToken,
  injectCaptchaToken,
  isSitekeylessHCaptchaEnclave,
  solveCaptcha,
  formatCaptchaSkipReason
} from './captcha-solver';
import { redactCaptchaSecrets } from './captcha-secrets';
import {
  defaultRealismDeps,
  humanizeMouse,
  pageDwellMs
} from './input-realism';

/** Result of trying to fill one field (used by the Tier 3 planner). */
export interface FillResult {
  id: string;
  ok: boolean;
  reason?: string;
}

export interface Tier3Plan {
  /** Fields that failed fill-verify and get ONE targeted retry. */
  retry: Array<{ id: string; error: string }>;
  /** True when the retry already ran and failed → surface needs-human in UI. */
  needsHuman: boolean;
}

/**
 * TIER 3: on fill-verify failure, plan ONE targeted retry per failing field
 * (retryDepth = 1 → retry; retryDepth ≥ 2 → needs-human). Pure function.
 */
export function planTier3Retry(results: FillResult[], retryDepth: number): Tier3Plan {
  const failed = results
    .filter((r) => !r.ok)
    .map((r) => ({ id: r.id, error: r.reason ?? 'fill failed' }));
  if (failed.length === 0) return { retry: [], needsHuman: false };
  if (retryDepth >= 2) return { retry: [], needsHuman: true };
  return { retry: failed, needsHuman: false };
}

/**
 * PR-D2: per-field closed-vocabulary cache (PR-D composite key + model-version
 * pin). Verified fills accumulate here under the CURRENT model; a promoted
 * entry (N>=3 verified, zero corrections) is the Layer-2 deterministic map.
 */
export const fieldCache = new FieldMappingCache();

/**
 * Per-session locator cache (Midscene-pattern quick win, PR #204): resolved
 * locators keyed on page fingerprint (URL + DOM structure) + field
 * description. A hit skips the model call; bounded LRU (100).
 */
export const locateCache = new LocateCache();

export interface AgentDeps {
  /**
   * TIER 2 test seam: the LLM call used for unmatched-field mapping. Defaults
   * to the real temperature-0 chat-completions client.
   */
  llmCall?: import('./llm-mapper').LlmCallFn;
  /**
   * Issue #551 test seam: the input-realism source (rng + delay). Defaults to
   * the real jittered clock — the workday page dwell alone is 20-60s of REAL
   * sleep, which no unit test should wait on. Tests inject a no-op delay.
   */
  realismDeps?: import('./input-realism').RealismDeps;
  /**
   * Locate-model split (PR #204): settings read for `locateModel`, passed to
   * resolveLocateModel for model-backed calls. Unset → single-model behavior.
   * A function so a Settings change takes effect on the next call.
   */
  locateModelPrefs?: () => { locateModel?: string | null };
  /**
   * Issue #558 §2 APPLY GATE: the fit threshold (0-1) below which a row's
   * SERVER cross-encoder fit auto-skips the row before any claim or browser
   * launch. Read fresh per row (a function) so config changes take effect on
   * the next row. Unset → resolveFitGateThreshold() (JOBLY_FIT_GATE_THRESHOLD
   * env override, default 0.35). Tests inject their own threshold.
   */
  fitGate?: () => number;
  applyStore: ApplyStore;
  getProfile: () => ProfileData | null;
  /**
   * r42 resume tailoring: the parsed base resume (the tailoring input).
   * Null when no resume is uploaded.
   */
  getResumeProfile?: () => Promise<{
    title: string;
    skills: string[];
    summary: string;
    text: string;
    contactLine: string;
  } | null>;
  /** r42 resume tailoring: the preference read per-run (the same seam as
   * captchaApiKey). False/absent = the original resume attaches. */
  resumeTailoring?: () => boolean;
  learnedLookup: (question: string) => string | null;
  /** v2: Settings-wins lookup — checked before learnedLookup when set. */
  settingsLookup?: (question: string) => string | null;
  /**
   * Issue #157: company-history lookup — memory facts about the target
   * company (prior application, rejection, 'do not apply'), consulted BEFORE
   * the deterministic fill. Returns ''/'null' when nothing is stored.
   */
  companyContextLookup?: (company: string) => string | null;
  /** C.Q ("Commonly Asked Questions") lookup — user-entered Q&A for fields
   * the AI cannot infer. Checked after profile fields, before learned answers. */
  cqLookup?: (question: string) => string | null;
  /**
   * Playbook-coverage slice 2 (docs/RESEARCH-ats-form-playbooks.md move 1):
   * the schema-fetch seam — the injected fetch for the Greenhouse
   * ?questions=true metadata endpoint (production: global fetch, which rides
   * the app-wide dispatcher; tests: a stub). Absent → the schema lane is
   * skipped and the page tiers scrape blind, as before.
   */
  schemaFetch?: (url: string) => Promise<{ ok: boolean; json?: unknown }>;
  /** Issue #506: persist an answer into the library after use — the AI's
   * drafts land here, so the next form asking the same thing fills from the
   * library with no AI call and no gate. */
  persistAnswer?: (question: string, answer: string) => void;
  /** Issue #506: the answer-source log — one entry per non-profile answer
   * (store | library | ai-drafted, + the draft's evidence). The journal and
   * the per-job log read this. */
  onAnswerSources?: (jobId: string, entries: AnswerSourceEntry[]) => void;
  /** Called when the agent pauses for review (per-job). */
  onReview: (payload: ReviewPayload) => void;
  /** Called on queue state changes so the UI can update. The row (freshly
   * read after the transition) is passed so narration can include company/
   * error without a second lookup — argless calls would bind undefined. */
  onStateChange: (jobId: string, state: string, row?: ApplicationRow) => void;
  /** Issue #102: apply narration no longer goes to chat — the run progress
   * modal derives everything from the queue broadcast. Kept optional and
   * UNUSED by the apply flow for backward compatibility of the deps shape. */
  onStatus?: (text: string) => void;
  /**
   * Round 3: real-time agent-activity emitter. Called at every REAL step of
   * the pipeline; the shell maps it onto the tracker (timestamp, humanize,
   * sanitize live there). `executionId` defaults to the jobId when the agent
   * emits per-job activity.
   */
  onActivity?: (event: {
    executionId: string;
    type: ActivityType;
    operation: string;
    detail?: string;
    parentExecutionId?: string;
  }) => void;
  /**
   * Directory for the agent browser profile. In CDP mode this is FIRST the
   * user's real Chrome profile dir to snapshot, then the agent's own
   * user-data-dir receives the copy. Falls back to a fresh dir when the
   * snapshot fails.
   */
  profileDir?: string;
  /** User's real Chrome profile dir (source of the snapshot). Auto-probed. */
  chromeProfileSourceDir?: string;
  /**
   * Issue #150: per-run read of the "Show apply browser window while
   * applying" preference. Read FRESH on every browser launch (not cached at
   * construction) so toggling the setting takes effect on the next apply run
   * without a restart. Unset/absent → visible (default ON per the original
   * design).
   */
  showBrowserPref?: () => boolean;
  /**
   * Test seam: launch the browser and return the connected context. Defaults
   * to the CDP-attach launcher (spawn real browser → connectOverCDP).
   */
  launchContext?: (profileDir: string) => Promise<BrowserContext>;
  /**
   * C-Hybrid Phase 1 (Task 1): full Driver seam — an implementation of the
   * Driver interface built per run. When set, the agent acts on the browser
   * ONLY through it. Default: the CDP-attach driver
   * (src/main/drivers/cdp-driver.ts), wired with the deps below — behavior
   * byte-for-byte identical to the pre-extraction launcher.
   */
  driverFactory?: () => Promise<Driver>;
  /** v12 D1: per-navigation deadline in ms. Default DEFAULT_NAVIGATION_TIMEOUT_MS. */
  navigationTimeoutMs?: number;
  /** Issue #295: deadline for the whole OPENING leg (launch + first goto).
   * Default DEFAULT_OPENING_DEADLINE_MS (60s). */
  openingDeadlineMs?: number;
  /** Issue #109: max Apply-click hops per job. Default MAX_APPLY_HOPS (2). */
  maxApplyHops?: number;
  /**
   * Issue #123: OTP polling seam. When present and the form contains an OTP
   * field, the agent clicks a "send code" control (if any), polls the user's
   * IMAP inbox and fills the code. Pure test seam — production wires
   * pollForOtp over email-imap.
   */
  pollForOtp?: typeof import('./apply-otp').pollForOtp;
  /** Issue #123: fetch recent inbox messages for OTP polling (may be async-absent). */
  fetchOtpMessages?: () => Promise<
    Array<{ uid: number; from: string; subject: string; date: string; body: string }>
  >;
  /** Restrict OTP matching to this sender (e.g. the ATS host). Optional. */
  otpSenderHint?: string;
  /**
   * Issue #123: called when the agent pauses for a human-in-the-loop blocker
   * (CAPTCHA, OTP timeout). The UI shows a modal; the run continues when the
   * user resolves it (resumeOtpWait / captcha-continue IPC).
   */
  onBlocker?: (jobId: string, blocker: { kind: 'captcha' | 'otp-timeout' | 'run-paused' | 'needs-user'; message: string }) => void;
  /** Resolves an in-flight blocker wait (user clicked Continue / retried). */
  resolveBlocker?: (jobId: string) => void;
  /**
   * Issue #297: 2Captcha API key for auto-solving CAPTCHAs. Null/absent → the
   * human-in-the-loop pause (issue #123) is the only path. Read per-run so a
   * Settings change takes effect on the next run.
   */
  captchaApiKey?: () => string | null;
  /** Issue #297: solver tuning (deadline/poll interval) — tests only. */
  captchaSolverOptions?: { pollIntervalMs?: number; deadlineMs?: number };
  /** r42: the self-hosted OhMyCaptcha solver URL (JOBLY_CAPTCHA_SOLVER_URL).
   * Null/absent → the local solver leg is skipped (2Captcha direct). */
  ohmySolverUrl?: () => string | null;
  /** r42: the budget split — fired on every successful captcha solve with
   * the solver that produced the token ('local' = the free self-hosted
   * OhMyCaptcha; '2captcha' = the paid fallback) and the job it solved for.
   * The journal carries it. */
  onCaptchaSolved?: (solver: 'local' | '2captcha', jobId: string) => void;
  /** r38 #480: the delay before the evidence re-probe on a failed first
   * verdict (SPAs render the confirmation asynchronously). Default 2500ms;
   * tests pass a small value. */
  evidenceReprobeDelayMs?: number;
  /** Issue #123: max wait for the OTP email. Default 120s. */
  otpTimeoutMs?: number;
  /**
   * Issue #153: named-profile registry. When set and the run asks for a named
   * profile id (joblyProfile), launches go through the registry (persistent
   * user-data-dir + session reattach). Unset or id 'default' → today's
   * single-profile path, byte-for-byte.
   */
  profileRegistry?: ProfileRegistry;
  /** Issue #153: profile id for THIS run. Default 'default'. */
  joblyProfile?: () => string;
  /**
   * Explicit-count plans ("apply to the 3 best-fit jobs"): when non-null,
   * queue pickup (processNextQueued) only processes these job ids — the run
   * is scoped to the planned rows. Null/absent = whole queue (default).
   * An EMPTY set = a drained plan: nothing may auto-start until a new run
   * re-opens the scope. A function so a new plan re-scopes the ongoing run.
   */
  queueScope?: () => Set<string> | null;
  /**
   * Issue #239: called when a scoped lookup finds no planned row in an
   * active state — the explicit-count plan has drained. The shell must mark
   * the scope drained HERE (e.g. swap it for an empty set), not clear it in
   * onStateChange: singleFlight schedules a deferred processNextQueued after
   * the guard releases, and a scope cleared to null mid-guard let that
   * deferred advance see "whole queue" and pick up unplanned rows — the
   * 3-job plan kept processing the entire queue.
   */
  onScopeDrained?: () => void;
  /**
   * PR-J §Scheduling: when present, queue pickup consults the scheduler
   * (per-domain serialization, 2–8 min gaps, daily cap, 8–22h window) before
   * starting the next job. A not-ok decision leaves the row queued and
   * schedules the retry. A function form resolves lazily (the shell creates
   * the scheduler after the store). Unset = previous behavior byte-for-byte (tests).
   */
  scheduler?: ApplyScheduler | (() => ApplyScheduler | undefined);
  /**
   * Issue #361 (fail-closed): called when a job about to be processed turns
   * out to be excluded. The row is left queued, the site is never opened,
   * and the shell journals the skip as `excluded-skipped`. Optional — tests
   * without it just get the silent skip.
   */
  onExcludedSkipped?: (row: ApplicationRow) => void;
}

// ─── C-Hybrid Phase 1: launch mechanics moved to src/main/drivers/cdp-driver.ts ──
// defaultChromeProfileSourceDir / ProfileInUseError / LaunchForProfileResult /
// listLiveTargets / launchForProfile / persistSessionForProfile are extracted
// verbatim into the CDP driver module (refactor, zero behavior change).
// Re-exported so the public surface — and every suite importing them from
// apply-agent — stays intact.
export {
  launchForProfile,
  persistSessionForProfile,
  listLiveTargets
};
export { ProfileInUseError } from './drivers/cdp-driver';
export type { LaunchForProfileResult } from './drivers/cdp-driver';

/**
 * Pure URL-match check for submit-after-navigation (issue #23, security-4):
 * the agent page must still be on the job's URL when Submit is approved.
 * Normalized so a trailing slash or identical lowercase scheme/host passes.
 */
export function agentWindowMatchesJob(windowUrl: string, jobUrl: string): boolean {
  const norm = (u: string): string => {
    try {
      const parsed = new URL(u);
      return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
      return u.replace(/\/+$/, '');
    }
  };
  return norm(windowUrl) === norm(jobUrl);
}

export class ApplyAgent {
  private deps: AgentDeps;
  /** C-Hybrid Phase 1: the browser is reached ONLY through the Driver
   * interface (default: CDP-attach driver). */
  private driver: Driver | null = null;
  private page: DriverPage | null = null;
  /** r21 (#463 canary-1): the post-redirect DESTINATION url per job — the
   * /apply redirect lands on the real ATS, and the per-ATS analytics must
   * attribute the run there (the listing url fingerprints as 'unknown'). */
  private destinationUrls = new Map<string, string>();
  /** PART 2 captcha failsafe: rows parked awaiting-review with an unsolved
   * captcha — jobId → title. Pruned at each emission (rows that left the
   * review gate drop out); the aggregated needs-you notification lists them
   * all. One stubborn captcha never stalls the batch — the queue advances. */
  /** r18 re-drive (#434): the exact fill plan of the run currently parked at
   * awaiting-review — mapped field ids/values + resume paths + the recorded
   * URL. doSubmit's recovery replays it to rebuild the reviewed form when the
   * page handle died across the pause. Null outside a parked run. */
  private lastFillPlan: {
    url: string;
    fields: Array<{ id: string; value: string }>;
    resumePath: string | null;
    coverLetterPath: string | null;
    /** r20 (#434): the scraped id of the resume FILE field (when the form has
     * one) — its requirement is satisfied by the resumePath attachment, so
     * the gate's required-coverage check must count it as covered. */
    resumeFieldId: string | null;
    /** r19: ids of the scraped REQUIRED fields — the gate refuses only when a
     * required answer is genuinely missing or a supplied required answer
     * failed; optional answers never block the submission. */
    requiredIds: string[];
    /** r38 #479: the review-dialog answer ids THIS row owns (the payload's
     * mapped keys + unmapped question ids) — doSubmit bounds the caller's
     * answer set to these, so a stale review dialog's cross-job answers can
     * never reach another employer's form. */
    reviewIds: string[];
  } | null = null;
  /** Fill-coverage capture (follow-up): per-job found/filled/missed, set at
   * the fill-completion point and read by the terminal journal append. */
  private coverage: Map<string, FillCoverage> = new Map();
  /** Read the last recorded fill coverage for a job (for the journal). */
  coverageFor(jobId: string): FillCoverage | undefined {
    return this.coverage.get(jobId);
  }
  /** v8 QA D2 flag: the cached driver's context was destroyed (browser
   * killed / crashed) — the next pageForJob rebuilds it behind the
   * PR-B relaunch gate. */
  private contextDestroyed = false;
  /** Issue #153: profile id the cached context belongs to (null = legacy). */
  private contextProfileId: string | null = null;

  /**
   * Single-flight guard (issue #23, bugs-7): only one submit/processJob may
   * be in flight at a time. Both are keyed on the same job pipeline — a
   * second Submit click while one is resolving must not click the real form
   * again, and a second processJob must not double-fill.
   */
  private inFlight: Promise<void> | null = null;

  /**
   * v12 QA blocker D3: cooperative cancellation. cancel() sets this while a
   * fill is running; doProcessJob checks it at safe points (after navigation
   * settles, before submit) and abandons the run without touching the form.
   */
  private cancelRequested = new Set<string>();

  /** PR-B: the job the current singleFlight run is working (relaunch-gate key). */
  private currentJobId: string | null = null;

  /**
   * Issue #260 (BUG-2): hard run-stop latch. The shell's cancel-all arms it
   * BEFORE cancelling rows; processNextQueued() refuses every auto-pickup
   * while set — including the deferred advance singleFlight schedules after
   * the guard releases. Without it, agent.cancel() fires onStateChange → the
   * shell's chain call starts the next queued row before the sweep has
   * excluded it: the stop re-started applying by itself and relaunched the
   * browser. Cleared ONLY by an explicit user restart (startApplyRun /
   * apply:retry) — a stopped queue stays stopped.
   */
  private runStopped = false;

  /**
   * PR-A: epoch captured at claim time (null = legacy, control plane not
   * armed). Every acting path re-proves it against the DB before it acts.
   */
  private claimedEpoch: number | null = null;

  /**
   * Playbook-coverage slice 2: the Greenhouse schema pre-pass loader.
   * Hosted board URL + an injected schemaFetch → the documented
   * ?questions=true response parsed into fields and resolved through the
   * SAME precedence as the page tiers. Any failure (no token, no seam, HTTP
   * failure, malformed body) degrades to an EMPTY plan — the page tiers
   * proceed unchanged. Never throws.
   */
  private async loadGreenhouseSchemaPlan(
    url: string,
    lookup: (question: string) => string | null,
    profile: unknown
  ): Promise<Map<string, string>> {
    const req = greenhouseSchemaRequest(url);
    if (!req || !this.deps.schemaFetch) return new Map();
    try {
      const res = await this.deps.schemaFetch(req.url);
      if (!res?.ok) return new Map();
      const parsed = parseGreenhouseSchema(res.json as RawGreenhouseSchema);
      return planFromSchema(parsed, profile as ProfileData, lookup).mapped;
    } catch {
      return new Map();
    }
  }

  /**
   * Issue #248: per-run identical-failure circuit breaker. Tripped on the 3rd
   * consecutive identical failure reason → the remaining queued rows pause
   * and the run-level blocker modal asks the user to continue or stop.
   * Reset by resumeRun() (an explicit user restart opens a fresh run).
   */
  private breaker = new FailureBreaker();
  private breakerTripped = false;

  /**
   * Run `task` under the single-flight guard. If another operation is in
   * flight, the caller waits for it to settle and then refuses (no page
   * interaction happens). The guard is set synchronously BEFORE the task
   * body runs, so two concurrent calls (and the task's own synchronous
   * onStateChange callbacks) cannot slip past it — issue #129 H2: the task
   * body runs synchronously up to its first await, and a sync handler that
   * advanced the queue inside that window saw isBusy() === false and started
   * every queued job at once.
   */
  private singleFlight(task: () => Promise<void>): Promise<void> {
    if (this.inFlight) {
      const prior = this.inFlight;
      return prior.then(() => {
        throw new Error('another apply operation is already in flight');
      });
    }
    // The placeholder guard must be in place BEFORE task() runs: an async
    // task body executes synchronously up to its first await, and a sync
    // onStateChange handler advancing the queue inside that window saw
    // isBusy() === false and started every queued job at once (#129 H2).
    this.inFlight = new Promise<void>(() => {});
    let run: Promise<void>;
    try {
      run = task();
      // swap the placeholder out for the real run promise (synchronously,
      // so the guard identity check in finally works)
      this.inFlight = run;
    } catch (err) {
      // task() threw synchronously: release the placeholder guard, then
      // rethrow — the caller sees the error, isBusy() returns false.
      this.inFlight = null;
      throw err;
    }
    return run.finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null;
        // Issue #129 H2: doProcessJob/submit fire onStateChange while the
        // guard is held — the shell's auto-advance (processNextQueued) is
        // rejected as busy and lost. Retry once after the guard releases so
        // multi-job batches continue to the next job. The callback can also
        // land after shutdown (store closed) — a throw there would be an
        // unhandled rejection, so it is swallowed.
        setImmediate(() => {
          try {
            this.processNextQueued();
          } catch {
            // store already closed / shutting down — nothing to advance
          }
        });
      }
    });
  }

  /** True while a submit/processJob is in flight (used by processNextQueued). */
  isBusy(): boolean {
    return this.inFlight !== null;
  }

  /**
   * PR-B §Relaunch gating (docs/control-plane-safety-design.md §PR-B): EVERY
   * Chrome relaunch path asks the DB first. Relaunch only when autopilot is on
   * (read fresh every time), the row is still in an active state, and the
   * epoch still matches the claim. This kills the crash-handler-resurrects-
   * own-kill bug: the handler that observes its own kill can no longer undo it.
   */
  relaunchAllowed(jobId: string): boolean {
    const store = this.deps.applyStore;
    if (!store.controlArmed()) return true; // legacy, control plane not armed
    if (!store.controlAutopilotOn()) return false;
    const row = store.getByJobId(jobId);
    if (!row || (row.state !== 'filling' && row.state !== 'awaiting-review')) return false;
    return this.claimedEpoch === null || row.epoch === this.claimedEpoch;
  }

  /**
   * Issue #260: run-stop latch control. `stopRun()` arms the latch so the
   * auto-advance can never re-launch a stopped run; `resumeRun()` clears it
   * for an explicit user restart (startApplyRun / apply:retry) ONLY.
   */
  stopRun(): void {
    this.runStopped = true;
  }

  resumeRun(): void {
    this.runStopped = false;
    this.claimedEpoch = null;
    this.breaker = new FailureBreaker();
    this.breakerTripped = false;
  }

  constructor(deps: AgentDeps) {
    this.deps = deps;
  }

  /**
   * Launch (or reuse) the browser through the Driver interface. Default
   * implementation: the CDP-attach driver (spawn the user's real Chrome /
   * Edge fallback with a minimal flag set, attach over CDP). Test seams:
   * `driverFactory` replaces the whole driver; `launchContext` replaces just
   * the CDP launcher (v8/v12 suites).
   */
  private async makeDriver(): Promise<Driver> {
    if (this.deps.driverFactory) return this.deps.driverFactory();
    // Phase 2: the driver registry (JOBBY_APPLY_DRIVER env / jobly.env) selects
    // the implementation. DEFAULT PATH (no override / 'cdp'): construct the CDP
    // driver INLINE — byte-for-byte the pre-refactor wiring AND pre-refactor
    // await depth. Routing the default through createDriver()'s async boundary
    // added microtask hops between the row's 'filling' state change and the
    // launch, flipping the launch/state ordering the stop-epoch suites pin
    // (tests/control-plane.test.ts, tests/issue-260-queue-stop-sticks.test.ts).
    const requested = process.env.JOBBY_APPLY_DRIVER?.trim();
    if (!requested || requested === 'cdp') {
      const driver = createCdpDriver({
        chromeProfileSourceDir: this.deps.chromeProfileSourceDir,
        showBrowserPref: this.deps.showBrowserPref,
        launchContext: this.deps.launchContext,
        profileRegistry: this.deps.profileRegistry,
        joblyProfile: this.deps.joblyProfile
      });
      const profileDir = this.deps.profileDir ?? '';
      if (!profileDir) throw new Error('no chrome-profile directory configured');
      await driver.connect(profileDir);
      return driver;
    }
    // Non-default selection: resolve through the registry (probe for the
    // OPTIONAL drivers, cdp fallback on an unavailable probe).
    const { driver: resolved, id } = await createDriver();
    if (id === 'cdp') {
      const cdp = resolved as CdpDriver;
      cdp.setOptions({
        chromeProfileSourceDir: this.deps.chromeProfileSourceDir,
        showBrowserPref: this.deps.showBrowserPref,
        launchContext: this.deps.launchContext,
        profileRegistry: this.deps.profileRegistry,
        joblyProfile: this.deps.joblyProfile
      });
    }
    const profileDir = this.deps.profileDir ?? '';
    if (!profileDir) throw new Error('no chrome-profile directory configured');
    if (id === 'cdp') await (resolved as CdpDriver).connect(profileDir);
    return resolved;
  }

  private async pageForJob(): Promise<DriverPage> {
    if (this.page && !this.page.isClosed()) return this.page;
    // PR-B relaunch gate: a dead page triggers the relaunch path below — only
    // with the DB's permission (autopilot on + active run + epoch match).
    if (this.currentJobId && !this.relaunchAllowed(this.currentJobId)) {
      throw new Error(`relaunch gate closed for ${this.currentJobId} (stopped or epoch moved) — not relaunching`);
    }
    try {
      this.page = await this.newDriverPage();
      return this.page;
    } catch (err) {
      // v8 QA D2: the cached context died (Chrome killed / crashed). Drop it
      // and relaunch ONCE so a retry actually relaunches instead of failing
      // forever with "Target page, context or browser has been closed".
      // PR-B: the relaunch itself is gated — no resurrection after a stop.
      if (this.currentJobId && !this.relaunchAllowed(this.currentJobId)) {
        throw new Error(`relaunch gate closed for ${this.currentJobId} — refusing to relaunch a killed browser`);
      }
      this.contextDestroyed = true;
      this.driver = null;
      this.page = null;
      const message = String((err as Error).message ?? err);
      console.error('[apply-agent] browser context died — relaunching:', message);
      this.page = await this.newDriverPage();
      return this.page;
    }
  }

  /** One page-opening attempt against the current driver. A fresh driver is
   * built when none is cached or the cached one was destroyed. */
  private async newDriverPage(): Promise<DriverPage> {
    // v8 QA D2: a cached context can die out from under us (the browser is
    // killed, a crash, or the profile was locked by a stale instance).
    // Detect a destroyed cached driver and rebuild instead.
    // PR-B relaunch gate: only with the DB's permission (no resurrection).
    if (this.driver && this.contextDestroyed) {
      if (this.currentJobId && !this.relaunchAllowed(this.currentJobId)) {
        throw new Error(`relaunch gate closed for ${this.currentJobId} — not relaunching`);
      }
      console.error('[apply-agent] cached browser context was closed — relaunching');
      this.driver = null;
      this.page = null;
    }
    if (!this.driver) {
      this.driver = await this.makeDriver();
      this.contextDestroyed = false;
    }
    return await this.driver.newPage();
  }

  /**
   * Issue #551 (arbeitnow anatomy): an Apply click can open the destination
   * ATS in a POPUP TAB while the listing page never advances. Poll the
   * driver's open pages for a newcomer (a URL that was not open before the
   * click), wait for it to settle, and hand it back as the new working page.
   * Bounded (~8s); null when the driver cannot enumerate pages or no popup
   * appeared (the common single-tab case).
   */
  private async adoptPopupPage(preClickUrls: Set<string>): Promise<DriverPage | null> {
    const pagesOf = this.driver?.pages;
    if (!pagesOf) return null;
    const list = async (): Promise<DriverPage[]> => {
      try {
        return (await pagesOf.call(this.driver)) ?? [];
      } catch {
        return [];
      }
    };
    for (let i = 0; i < 12; i++) {
      const pages = await list();
      const newcomer = pages.find(
        (p) =>
          !p.isClosed() &&
          !preClickUrls.has(p.url()) &&
          /^https?:\/\//i.test(p.url())
      );
      if (newcomer) {
        await newcomer
          .waitForLoadState('domcontentloaded', { timeout: 15_000 })
          .catch(() => {});
        return newcomer;
      }
      await this.page?.waitForTimeout?.(700).catch?.(() => {});
    }
    return null;
  }

  async close(): Promise<void> {
    if (this.page && !this.page.isClosed()) await this.page.close().catch(() => {});
    if (this.driver) await this.driver.close().catch(() => {});
    this.page = null;
    this.driver = null;
    this.contextDestroyed = false;
    this.contextProfileId = null;
    // The spawned browser is ours: shutting the agent down shuts it down too
    // (the CDP driver kills the child it spawned inside driver.close()).
  }

  /** Issue #366: the OS pid of the browser the current driver spawned (the
   * shell's stop path feeds it to the tree-kill fallback). Undefined when no
   * driver is live or the session was reattached (not ours to kill). */
  spawnedPid(): number | undefined {
    return this.driver?.spawnedPid?.();
  }

  /** r21 (#463 canary-1): the post-redirect destination url recorded for a
   * job (the real ATS page the /apply redirect landed on), or null — the
   * journal attributes the run to THIS url's fingerprint. */
  destinationUrl(jobId: string): string | null {
    return this.destinationUrls.get(jobId) ?? null;
  }

  /**
   * Issue #248: called after a row failed with a user-facing reason. On the
   * 3rd consecutive identical reason, pause the remaining queued rows and
   * raise the run-level blocker so the user can continue or stop.
   */
  private checkFailureBreaker(reason: string): void {
    if (this.breakerTripped || !this.breaker.record(reason)) return;
    this.breakerTripped = true;
    try {
      const paused = this.deps.applyStore.pauseQueued(BREAKER_MESSAGE);
      for (const pausedJobId of paused) {
        this.deps.onStateChange(pausedJobId, 'paused', this.deps.applyStore.getByJobId(pausedJobId));
      }
      this.deps.onBlocker?.('run', { kind: 'run-paused', message: BREAKER_MESSAGE });
    } catch {
      // breaker pause is best-effort — never masks the original failure
    }
  }

  /** Process one queued job end-to-end up to the review pause. */
  processJob(jobId: string): Promise<void> {
    return this.singleFlight(() => this.doProcessJob(jobId));
  }

  private async doProcessJob(jobId: string): Promise<void> {
    const { applyStore } = this.deps;
    this.currentJobId = jobId;
    const row = applyStore.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    // Issue #361 (fail-closed): re-check the exclusion at EXECUTION time —
    // before any claim or browser launch. The caller's job set was resolved
    // earlier (plan scope, queue snapshot); an exclusion applied since then,
    // or a caller passing an excluded id directly, must never reach the site.
    // If the exclusion state cannot be determined the row cannot be here
    // (getByJobId above threw), so this check is the last gate.
    if (row.excluded) {
      console.warn(`[apply-agent] job ${jobId}: excluded — skipped without opening the site`);
      this.deps.onExcludedSkipped?.(row);
      return;
    }
    // Issue #558 §2 APPLY GATE: a row whose SERVER cross-encoder fit is below
    // the configured threshold is auto-skipped before any claim or browser
    // launch — never applied, the skip logged on the row (the journal carries
    // it via onStateChange). Rows with NO server score are never gated (the
    // local-fallback rows); the threshold is CONFIG (JOBLY_FIT_GATE_THRESHOLD
    // env override, default 0.35).
    const gate = typeof this.deps.fitGate === 'function' ? this.deps.fitGate() : resolveFitGateThreshold();
    const serverFit = typeof row.ceFitScore === 'number' && Number.isFinite(row.ceFitScore) ? row.ceFitScore : null;
    if (serverFit !== null && serverFit < gate) {
      const reason = `fit_below_threshold — server fit ${serverFit.toFixed(2)} < ${gate} (the feed's ranker scored this job below your apply threshold)`;
      console.warn(`[apply-agent] job ${jobId}: ${reason}`);
      applyStore.setState(jobId, 'skipped', reason);
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_failed',
        operation: 'fitGateSkipped',
        detail: reason
      });
      this.deps.onStateChange(jobId, 'skipped', applyStore.getByJobId(jobId));
      return;
    }
    /** v12 D3: bail out at a safe point, marking the row cancelled. */
    const checkCancel = (): boolean => {
      if (!this.cancelRequested.has(jobId)) return false;
      this.cancelRequested.delete(jobId);
      // cancel() already flipped the row; only transition if it's still filling
      const current = applyStore.getByJobId(jobId)?.state;
      if (current === 'filling') {
        applyStore.setState(jobId, 'cancelled');
        this.deps.onStateChange(jobId, 'cancelled', applyStore.getByJobId(jobId));

      }
      return true;
    };
    try {
      // PR-A §4: queue-pop CAS — claim only while the DB says autopilot is on.
      // The legacy setState path stays for un-armed stores (no control row
      // written yet); once armed, changes!==1 means a stop raced us: do not act.
      if (applyStore.controlArmed()) {
        this.claimedEpoch = applyStore.getControl().stop_epoch;
        const claim = applyStore.casClaim(jobId, `run-${this.claimedEpoch}`, this.claimedEpoch);
        if (!claim.claimed) return;
        this.deps.onStateChange(jobId, 'filling', applyStore.getByJobId(jobId));
      } else {
        this.claimedEpoch = null;
        applyStore.setState(jobId, 'filling');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      }
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'started',
        operation: 'processJob',
        detail: row.company
      });
      if (checkCancel()) return;

      // security-1 (issue #25): re-validate at the goto boundary — the
      // approval row may predate client-side validation or come from a
      // smuggled payload. Never load file:/data:/etc. into the browser that
      // holds the user's saved site logins.
      try {
        assertHttpUrl(row.url);
      } catch (err) {
        const raw = String((err as Error).message ?? err);
        console.error(`[apply-agent] job ${jobId}: ${raw}`);
        applyStore.setState(jobId, 'failed', friendlyFailure(raw));
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }

      // User directive (2026-12-15): LinkedIn is excluded from apply runs —
      // login-wall blocks the agent; skip those jobs with a clear reason.
      // Loopback/mock ATS targets are equally rejected: the agent must only
      // ever drive REAL job-posting links.
      if (/linkedin\.com/i.test(row.url)) {
        const reason = 'LinkedIn excluded from apply runs (login-wall) — apply on the company site instead';
        console.error(`[apply-agent] job ${jobId}: ${reason}`);
        applyStore.setState(jobId, 'failed', reason);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
      if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(row.url)) {
        const reason = 'mock/loopback ATS target rejected — the apply agent only drives real job postings';
        console.error(`[apply-agent] job ${jobId}: ${reason}`);
        applyStore.setState(jobId, 'failed', reason);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }

      this.deps.onActivity?.({ executionId: jobId, type: 'browser_started', operation: 'launchOverCdp' });
      // Issue #312: the guide promises the job log records the opening — one
      // entry at leg start so a hang here is never "zero telemetry".
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_call',
        operation: 'openApplicationPage',
        detail: 'Opening application page…'
      });
      // Issue #295: the whole OPENING leg (browser launch + first navigation)
      // is bounded — a hung launch (connectOverCDP never settling) held the
      // singleFlight guard forever and every retry silently no-op'd. On
      // expiry the row fails with the guide's promised copy, the guard
      // releases, and the run continues to the next job.
      const openingDeadlineMs =
        this.deps.openingDeadlineMs ?? DEFAULT_OPENING_DEADLINE_MS;
      const openLeg = async (): Promise<DriverPage> => {
        const page = await this.pageForJob();
        const navTimeoutMs = this.deps.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
        await page.goto(row.url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.min(navTimeoutMs, 45_000)
        });
        return page;
      };
      let page: DriverPage;
      let openingDeadlineAt = Date.now() + openingDeadlineMs;
      try {
        const leg = openLeg();
        // A leg that lost the race may still reject later (hung launch) — its
        // late rejection must not become an unhandled process error.
        void leg.catch(() => {});
        page = await withDeadline(leg, openingDeadlineMs, () => new OpeningDeadlineError());
      } catch (err) {
        if (!(err instanceof OpeningDeadlineError)) throw err;
        const reason = 'opening the application page timed out (launch or navigation deadline exceeded)';
        console.error(`[apply-agent] job ${jobId}:`, reason);
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'failed',
          operation: 'openApplicationPage',
          detail: reason
        });
        applyStore.setState(jobId, 'failed', friendlyFailure(reason));
        this.deps.onStateChange(jobId, 'failed', applyStore.getByJobId(jobId));
        return;
      }
      // Legacy test doubles don't implement waitForTimeout; degrade to a no-op.
      const pause = (ms: number) =>
        typeof page.waitForTimeout === 'function' ? page.waitForTimeout(ms) : Promise.resolve();
      this.deps.onActivity?.({ executionId: jobId, type: 'browser_navigated', operation: 'navigate' });
      // PR-A §6: re-prove autopilot from the DB after the opening leg — a stop
      // that landed while the launch/navigation was in flight must abort the
      // run before any form interaction.
      if (applyStore.controlArmed() && !applyStore.controlAutopilotOn()) {
        applyStore.requeueOnInfraDeath(jobId);
        return;
      }
      // Locator cache (PR #204): a fresh navigation invalidates the previous
      // page's entries — the new page has a different fingerprint anyway,
      // this just keeps the LRU clean of dead keys.
      locateCache.clear();
      // v12 D1: the navigation itself ran under the OPENING deadline above
      // (issue #295); a goto timeout lands in doProcessJob's catch below with
      // the friendly timeout copy.
      if (checkCancel()) return;

      // Issue #109: APPLY-HOP navigation. Pool posting URLs are landing
      // pages; the application form is 1-2 clicks deeper (Workday needs
      // Apply → "Apply manually"; ADP one Apply; iCIMS's Apply lives inside
      // #icims_content_iframe). While no form is scrapable, find and click
      // an Apply-type control, then wait again. Hops are reported via
      // onActivity only (chat narration banned — issue #102/#106 contract).
      // Issue #431: a plausible Apply control OUTRANKS whatever form the page
      // scrapes — job boards embed newsletter/search/login <form>s that scrape
      // fine but are not applications (r16: arbeitnow's subscribe box was
      // filled instead of following Apply Now to the real ATS). The per-hop
      // decision (nextApplyHopAction) follows the CTA first; a form is
      // accepted only when no Apply control exists, or the same control was
      // already clicked and the page did not advance.
      const applyHops = Math.max(0, this.deps.maxApplyHops ?? MAX_APPLY_HOPS);
      const seenCandidateKeys = new Set<string>();
      // Item 3: Workday breakage probes — the canary matrix reads these.
      // The wizard moves between frames across hops, its virtualized DOM
      // re-renders, and the consent wall reappears mid-flow (WORKDAY_FLOW
      // breakageClasses). Each detection journals as a step-level entry via
      // the shell (item 1), so the per-ATS report shows WHICH class hit.
      const workdayFlow = fingerprintAts(row.url) === 'workday';
      const frameSnapshot = () => {
        const frames = typeof page.frames === 'function' ? page.frames() : [];
        return {
          count: frames.length,
          urls: frames.map((f) => {
            try {
              return f.url();
            } catch {
              return '';
            }
          })
        };
      };
      for (let hop = 0; hop < applyHops; hop++) {
        // Issue #512 — candidate detection is a BOUNDED WAIT, not a single
        // probe: Workday's Apply button (<a data-automation-id="adventureButton">)
        // renders ~11s after the landing page loads, so a one-shot
        // findApplyCandidateOnPage under the DOMContentLoaded marker returns
        // null and the hop wrongly stops with "didn't load a form" (the #510
        // class). Poll until a candidate appears, capped by the OPENING
        // deadline so expiry still fails the row (issue #295 contract).
        // Cookie/consent walls (Workday, ADP) mask the Apply control — dismiss
        // each pass before probing (issue #109 + #512A broadened set).
        const candidate = await (async () => {
          const waitDeadline = openingDeadlineAt ? Math.min(Date.now() + 15_000, openingDeadlineAt) : Date.now() + 15_000;
          // Bound by probe count too: Date.now() is frozen under fake timers and
          // test page stubs resolve waitForTimeout immediately, so the clock
          // alone would spin forever (CI hang) or for 15s of real time.
          const maxProbes = Math.ceil(15_000 / 700);
          let cand: Awaited<ReturnType<typeof findApplyCandidateOnPage>> = null;
          for (let probe = 0; probe < maxProbes; probe++) {
            await dismissConsentWall(page).catch(() => false);
            cand = await findApplyCandidateOnPage(page).catch(() => null);
            if (cand || Date.now() >= waitDeadline) break;
            await pause(700);
          }
          return cand;
        })();
        const probe = await scrapeFields(page).catch(() => ({ ok: false as const, error: '' }));
        const decision = nextApplyHopAction({
          form: { ok: probe.ok },
          candidate: candidate
            ? { key: `${candidate.href}|${candidate.selector}|${candidate.text}` }
            : null,
          seenKeys: seenCandidateKeys
        });
        if (decision.action !== 'click') break;
        seenCandidateKeys.add(decision.key);
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_call',
          operation: 'clickApply',
          detail: `hop ${hop + 1}: clicking "${candidate!.text.slice(0, 40)}"`
        });
        // Issue #551 (arbeitnow anatomy): the Apply click can open the
        // destination ATS in a POPUP TAB (target=_blank) while the listing
        // page never advances — r47 hopped twice on the same listing and
        // never followed it. Snapshot the open pages BEFORE the click so the
        // newcomer can be recognized and adopted as the working page.
        const preClickUrls = new Set(
          await (this.driver?.pages?.bind(this.driver)?.() ?? Promise.resolve([] as DriverPage[]))
            .then((ps) => ps.map((p) => p.url()))
            .catch(() => [])
        );
        const framesBefore = workdayFlow ? frameSnapshot() : null;
        try {
          await clickApplyCandidate(page, candidate!);
        } catch {
          this.deps.onActivity?.({
            executionId: jobId,
            type: 'tool_failed',
            operation: 'clickApply',
            detail: `hop ${hop + 1}: could not click the Apply control`
          });
          break;
        }
        // Same guard as the initial goto: a hop that times out must not hang.
        await page
          .waitForLoadState('domcontentloaded', { timeout: 15_000 })
          .catch(() => {});
        // SPA hops (Workday's wizard opens as an in-page modal): give the app
        // real time to mount the next screen.
        await pause(3_000);
        const adopted = await this.adoptPopupPage(preClickUrls).catch(() => null);
        if (adopted) {
          this.deps.onActivity?.({
            executionId: jobId,
            type: 'tool_completed',
            operation: 'applyPopupAdopted',
            detail: `following the Apply popup to ${adopted.url()}`
          });
          page = adopted;
          // The cached handle must follow: recovery paths (pageForJob) and
          // the run teardown drive THIS page, not the listing's.
          this.page = adopted;
          locateCache.clear();
        }
        if (workdayFlow && framesBefore && detectIframeSwitch(framesBefore, frameSnapshot())) {
          this.deps.onActivity?.({
            executionId: jobId,
            type: 'tool_failed',
            operation: 'workdayFlowProbe',
            detail: 'iframe-switch: the frame set changed across the hop — cached locators are stale'
          });
        }
      }

      // Issue #512B — Workday sign-in-or-continue interstitial. After the
      // Apply hops, the wizard may pause on a "let's verify it's you" sheet
      // (Sign in vs Continue-without-account). If Workday and no form fields
      // are scrapable yet, look for and click the guest/continue control (the
      // wizard then renders the real form). Bounded: one continue attempt, and
      // only taken when there is genuinely no form to fill.
      if (workdayFlow) {
        const preContinueProbe = await scrapeFields(page).catch(() => ({ ok: false as const, error: '' }));
        if (!preContinueProbe.ok || preContinueProbe.fields.length === 0) {
          // Issue #551 (workday anatomy): the Start-Your-Application modal
          // mounts SECONDS after the Apply click — a single probe misses it
          // (r47's silent continue-step no-op). Poll for the guest/continue
          // control, bounded by probe count like the Apply-candidate poll.
          let continueCandidate: Awaited<ReturnType<typeof findContinueCandidateOnPage>> = null;
          const maxContinueProbes = 15;
          for (let probe = 0; probe < maxContinueProbes; probe++) {
            continueCandidate = await findContinueCandidateOnPage(page).catch(() => null);
            if (continueCandidate) break;
            await pause(700);
          }
          if (continueCandidate) {
            this.deps.onActivity?.({
              executionId: jobId,
              type: 'tool_call',
              operation: 'clickContinue',
              detail: `workday guest/continue: clicking "${continueCandidate.text.slice(0, 40)}"`
            });
            await dismissConsentWall(page).catch(() => false);
            const ok = await clickContinueCandidate(page, continueCandidate).catch(() => false);
            await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
            await pause(3_000);
            if (ok) {
              // Issue #551: the guest wizard mounts on its own ~12-15s after
              // this click (live spinner measured in qa-evidence/jl551) — the
              // OPENING budget, already spent by the hops, must not starve it.
              const extended = extendDeadlineAfterContinue(openingDeadlineAt, Date.now());
              this.deps.onActivity?.({
                executionId: jobId,
                type: 'tool_success',
                operation: 'clickContinue',
                detail: `guest/continue accepted — re-scraping (${Math.round(
                  Math.max(0, extended - openingDeadlineAt) / 1000
                )}s added for the wizard mount)`
              });
              openingDeadlineAt = extended;
            } else {
              this.deps.onActivity?.({
                executionId: jobId,
                type: 'tool_failed',
                operation: 'clickContinue',
                detail: 'guest/continue control could not be clicked'
              });
            }
          }
        }
      }

      // Issue #104: iCIMS (and other JS-rendered ATS pages) mount the form
      // AFTER domcontentloaded — an immediate scrape sees an empty page and
      // fails with "no form found on page". Wait for selector-based form
      // readiness (poll with backoff) before scraping. Progress goes to the
      // modal run feed via onActivity (issue #102), never to chat via onStatus.
      let ready = await waitForFormReady(page, {
        url: row.url,
        // Issue #248: the wait AND its Workday rechecks must fit INSIDE the
        // 60s OPENING deadline — expiry still fails the row with the guide
        // copy (issue #295 contract), never past it.
        deadlineAtMs: openingDeadlineAt,
        // Issue #248: the user sees progress while the slow form renders.
        onWaiting: () => {
          this.deps.onActivity?.({
            executionId: jobId,
            type: 'waiting_input',
            operation: 'waitForFormReady',
            detail: 'waiting for the form to render…'
          });
        },
        // Readiness = the real scrape succeeding — same evaluator the fill
        // step uses, so "ready" can never disagree with "scrapable".
        // Issue #431: a rejected non-application page (newsletter/subscribe/
        // search/login widget only) fails FAST instead of polling to the
        // deadline — polling cannot turn a widget into an application form.
        probe: async () => {
          const s = await scrapeFields(page);
          if (!s.ok) {
            return /non-application form/i.test(s.error)
              ? { form: false, fields: 0, reject: { reason: s.error } }
              : { form: false, fields: 0 };
          }
          return { form: true, fields: s.fields.length };
        }
      }).catch(() => ({ ok: false as const, error: 'no form found on page' }));
      // Issue #558 §3 (PR-5) — REDIRECT REPAIR: a board job whose apply URL
      // bounced off the board host with no form gets ONE rebuild via the
      // public board API conventions (Ashby -> forms.ashbyhq.com direct;
      // Greenhouse/Lever/SmartRecruiters -> the same board host), re-navigated
      // and re-readiness-checked. Only if that still renders no form does the
      // row fail as `redirect_bounce`.
      if (!ready.ok && row) {
        try {
          const rebuilt = boardApplyRebuild({ source: row.source, url: row.url });
          const bounced = isBoardBounce(row.url, page.url());
          if (
            rebuilt &&
            bounced &&
            rebuilt !== this.destinationUrl(jobId) &&
            rebuilt !== page.url() &&
            /^https?:\/\//i.test(rebuilt)
          ) {
            this.deps.onActivity?.({
              executionId: jobId,
              type: 'tool_call',
              operation: 'redirectRepair',
              detail: `rebuilding the board apply URL -> ${rebuilt}`
            });
            let rebuiltOk: { ok: boolean; fields: number } | null = null;
            try {
              await page.goto(rebuilt, { waitUntil: 'domcontentloaded', timeout: 45_000 });
              await page.waitForTimeout(2_000);
              rebuiltOk = await waitForFormReady(page, {
                url: rebuilt,
                deadlineAtMs: openingDeadlineAt,
                onWaiting: () => {},
                probe: async () => {
                  const s = await scrapeFields(page);
                  if (!s.ok) return { form: false, fields: 0 };
                  return { form: true, fields: s.fields.length };
                }
              }).catch(() => ({ ok: false as const, error: 'no form found on rebuilt page' }));
            } catch {
              rebuiltOk = null;
            }
            if (rebuiltOk?.ok) {
              this.destinationUrls.set(jobId, page.url());
              ready = rebuiltOk;
            } else {
              // One rebuild failed → fail as redirect_bounce (never a blind
              // retry loop; never fabricated as any other cause).
              this.deps.onActivity?.({
                executionId: jobId,
                type: 'tool_failed',
                operation: 'redirectRepair',
                detail: `redirect_bounce: rebuilt to ${rebuilt} but still no form`
              });
              applyStore.setState(
                jobId,
                'failed',
                `redirect_bounce: the apply URL bounced off the ATS host and the rebuilt form (${rebuilt}) did not render`
              );
              this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
              return;
            }
          }
        } catch {
          // the rebuild is best-effort — fall through to the normal failure
        }
      }
      if (!ready.ok) {
        // Issue #551: when NO Apply candidate was ever seen the posting
        // itself is the likely problem — the copy names that instead of the
        // generic "didn't load a form" (r47's Ashby row hid the real story).
        const reason = userFacingFormFailure(ready.error, {
          sawApplyCandidate: seenCandidateKeys.size > 0
        });
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_failed',
          operation: 'waitForFormReady',
          detail: reason
        });
        applyStore.setState(jobId, 'failed', reason);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        this.checkFailureBreaker(reason);
        return;
      }
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_completed',
        operation: 'waitForFormReady',
        detail: `form ready with ${ready.fields} field(s)`
      });
      // r21 (#463 canary-1): the DESTINATION is known here — the /apply
      // redirect landed on the real ATS (job-boards.greenhouse.io, recruitee,
      // …), which is where the per-ATS analytics must attribute this run.
      // The listing url fingerprints as 'unknown'; the destination does not.
      this.destinationUrls.set(jobId, page.url());
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_completed',
        operation: 'applyDestination',
        detail: `applying on ${fingerprintAts(page.url())} (${page.url()})`
      });

      const scrape = await scrapeFields(page);
      this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'extractFormFields' });
      if (!scrape.ok) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_failed',
          operation: 'extractFormFields',
          detail: scrape.error
        });
        // A scrape failure after readiness still gets the user-facing copy —
        // the form rendered and then vanished (SPA redirect) is a real case.
        applyStore.setState(jobId, 'failed', userFacingFormFailure(scrape.error));
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }

      // ── PR-G: input realism ──
      // Page-level dwell (20–60s, jittered) BEFORE first interaction, measured
      // from page-ready (form readiness above) to the first action. Workday
      // gets the full dwell; other ATS get a jittered mouse approach only
      // (cheap realism, no runtime cost blowout). NO per-field micro-pauses.
      const realism = this.deps.realismDeps ?? defaultRealismDeps();
      const atsIsWorkday = fingerprintAts(row.url) === 'workday';
      if (atsIsWorkday) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'waiting_input',
          operation: 'pageDwell',
          detail: 'humanized reading pause before interacting with the form'
        });
        await realism.delay(pageDwellMs(realism.rng));
      }
      await humanizeMouse(page, realism).catch(() => {});
      if (checkCancel()) return;

      const profile = this.deps.getProfile();
      if (!profile) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'failed',
          operation: 'processJob',
          detail: 'no resume/profile uploaded'
        });
        applyStore.setState(jobId, 'failed', 'no resume/profile uploaded');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }

      // v2 settings-wins: settingsLookup (when wired) runs BEFORE learnedLookup
      // so an answer saved in Settings always beats one learned in chat.
      const lookup = this.deps.settingsLookup
        ? (q: string) => this.deps.settingsLookup!(q) ?? this.deps.learnedLookup(q)
        : this.deps.learnedLookup;
      // C.Q precedence: profile fields (inside mapForm) > C.Q pairs > learned.
      const { mapped, unmapped } = mapForm(scrape.fields, profile, lookup, this.deps.cqLookup);
      // Issue #157: company-history lookup — memory facts about the target
      // company (prior application, rejection, 'do not apply' nuances) are
      // pulled BEFORE the fill so they can inform the review payload. The
      // lookup itself is sync + local; failures are handled inside memory.ts
      // (never fails a run). Stored on the payload for the review step.
      const companyContext =
        this.deps.companyContextLookup?.(row.company)?.trim() ?? '';
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_completed',
        operation: 'extractFormFields',
        detail: `${scrape.fields.length} fields found`
      });
      this.deps.onActivity?.({ executionId: jobId, type: 'planning', operation: 'mapForm' });

      // ── TIER 0−: the Greenhouse SCHEMA PRE-PASS (playbook move 1) ──
      // On a hosted greenhouse board URL, fetch ?questions=true and compile
      // the fill plan from METADATA before any page tier runs — the page
      // scrape stays the executor/verifier, not the discoverer. The plan
      // goes through the SAME profile > C.Q > library precedence (mapField),
      // so a schema claim can never disagree with what the page tiers would
      // have resolved — metadata only moves the resolution earlier. A fetch
      // failure or a non-hosted URL degrades gracefully: the page tiers
      // proceed unchanged.
      const schemaPlanValues = await this.loadGreenhouseSchemaPlan(row.url, lookup, profile);

      // ── TIER 0: ATS recipe ──
      // Deterministic, per-ATS field naming. Claims what it can out of the
      // still-unmapped fields before any matching/LLM work — and the claims
      // become REAL fills: each claimed field's profile key is resolved
      // through the value allowlist here. (A bare claim used to only EXCLUDE
      // the field from the tiers below without filling anything, silently
      // leaving e.g. Greenhouse job_application[full_name] empty.)
      const ats = fingerprintAts(row.url);
      // Playbook-coverage slice 3: captchas are first-class PLAN inputs — the
      // expected submit captcha is named BEFORE filling begins (move 3), so
      // the token path is planned, not discovered mid-click. The runtime
      // classifier (#533) remains the enforcement; this is the heads-up.
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'planning',
        operation: 'captchaPlan',
        detail: CAPTCHA_PLAN_MESSAGE(ats)
      });
      const recipeMappings = applyRecipe(scrape.fields, ats);
      const allowlistForRecipe = buildValueAllowlist(profile, {});
      const recipeValues: Record<string, string> = {};
      for (const [fieldId, profileKey] of Object.entries(recipeMappings)) {
        const value = (profile as unknown as Record<string, unknown>)[profileKey];
        if (typeof value === 'string' && value.trim() !== '') {
          recipeValues[fieldId] = value.trim();
        } else {
          const allowValue = allowlistForRecipe[profileKey];
          if (typeof allowValue === 'string' && allowValue.trim() !== '') {
            recipeValues[fieldId] = allowValue.trim();
          }
        }
      }

      // ── TIER 0.5 (issue #158): deterministic semantic resolver ──
      // Weighted keyword scoring with guard-words + 0.7 confidence gate over
      // the unmapped fields (covers Workday data-automation-ids and any ATS
      // the recipes don't know). Deterministic-first: fills what it can
      // above the gate, leaves the rest for the model. Never guesses.
      const semanticMappings: Record<string, string> = {};
      const recipeClaimedIds = new Set(Object.keys(recipeMappings));
      const semanticUnclaimed = unmapped.filter((f) => !recipeClaimedIds.has(f.id));
      const allowlistForSemantic = buildValueAllowlist(profile, {});
      const semanticKeyToAllow = new Map<string, string>([
        ['person.first_name', 'first_name'],
        ['person.last_name', 'last_name'],
        ['person.full_name', 'full_name'],
        ['person.email', 'email'],
        ['person.phone', 'phone'],
        ['links.linkedin', 'linkedin'],
        ['links.github', 'github'],
        ['links.portfolio', 'website'],
        ['address.city', 'location'],
        ['address.country', 'location'],
        ['address.postal_code', 'location'],
        ['address.state', 'location'],
        ['address.line1', 'location'],
        ['experience.title', 'title']
      ]);
      for (const f of semanticUnclaimed) {
        const r = resolveField({
          id: f.id,
          label: f.label ?? '',
          nameAttr: f.nameAttr ?? '',
          // Item 3: the captured Workday contract id + the #432 question
          // hints — the resolver scores aria/placeholder, and the map fires
          // on data-automation-id instead of a name attribute Workday
          // usually leaves empty.
          automationId: f.automationId ?? null,
          ariaLabel: f.ariaLabel ?? null,
          placeholder: f.placeholder ?? null,
          type: f.type,
          options: f.options ?? []
        });
        if (r.key === null) continue; // below gate → model tier
        const allowKey = semanticKeyToAllow.get(r.key);
        if (!allowKey) continue; // no profile counterpart (education.* etc.)
        const value = allowlistForSemantic[allowKey];
        if (typeof value === 'string' && value.trim() !== '') {
          semanticMappings[f.id] = value.trim();
        }
      }

      // ── TIER 2 (PR-D2 closed vocabulary): forbidden-first check → per-field
      // FieldMappingCache → one closed-vocab LLM call. Values come ONLY from
      // profile substitution; raw model output always resolves ASK_USER.
      const recipeClaimed = new Set([
        ...Object.keys(recipeMappings),
        ...Object.keys(semanticMappings)
      ]);
      const stillUnmapped = unmapped.filter((f) => !recipeClaimed.has(f.id));
      let tier2Values: Record<string, string> = {};
      if (stillUnmapped.length > 0) {
        // Issue #157: company history is the LAST-resort answer — profile /
        // settings / learned beat it; it only fills questions nothing else
        // answers (e.g. "have you applied before?").
        const answerLookupForTier2 = (q: string): string =>
          this.deps.settingsLookup?.(q) ?? this.deps.learnedLookup(q) ?? companyContext;
        const answers: Record<string, string> = {};
        for (const f of stillUnmapped.filter((f) => !isForbiddenField(greenhouseLabel(f) || f.label || f.id))) {
          const a = answerLookupForTier2(f.label) ?? answerLookupForTier2(greenhouseLabel(f));
          if (a) answers[f.label || greenhouseLabel(f)] = a;
        }

        // ── PR-D2: forbidden check runs FIRST — before any cache or LLM call.
        // EEO/self-ID, salary, sponsorship, relocation, criminal history,
        // attestations resolve to ASK_USER ALWAYS, even with a warm cache
        // entry or a learned answer: those fields source ONLY from explicit
        // user-confirmed profile fields.
        const actionable = stillUnmapped.filter((f) => {
          const label = greenhouseLabel(f) || f.label || f.id;
          return !isForbiddenField(label);
        });
        // Forbidden fields never reach the cache or the model below — they
        // stay unmapped → review-payload unmapped + unansweredRequired.

        // ── PR-D2: FieldMappingCache (composite key + model-version pin) —
        // the Layer-2 deterministic map, consulted before the LLM call.
        const model = resolveLocateModel(this.deps.locateModelPrefs?.() ?? {});
        const allow = buildValueAllowlist(profile, answers);
        const cacheHits: Record<string, string> = {};
        const cacheMissFields = actionable.filter((f) => {
          const label = greenhouseLabel(f) || f.label || f.id;
          const key = fieldCacheKey(ats, label, f.type, '', '');
          const profileKey = fieldCache.getPromoted(key, model);
          if (!profileKey) return true;
          const value = allow[profileKey];
          if (typeof value === 'string' && value.trim() !== '') {
            cacheHits[f.id] = value.trim();
            return false;
          }
          return true;
        });

        let closedActions: Record<string, ClosedVocabAction> = {};
        if (cacheMissFields.length > 0) {
          const profileKeys = new Set(Object.keys(allow));
          // Locate-model split (PR #204 quick win): the Tier 2 mapping call is
          // a grounding-class call — it goes to the configured locate model
          // when set, else the current single model, byte-for-byte.
          const callLLM =
            this.deps.llmCall ??
            makeLlmCall({ model });
          const sentFields = cacheMissFields.map((f) => ({
            id: f.id,
            label: greenhouseLabel(f) || f.label,
            type: f.type
          }));
          const raw = await callLLM(closedVocabPrompt(sentFields, profileKeys)).catch(() => '');
          let parsed: unknown;
          try {
            parsed = JSON.parse(stripFence(raw));
          } catch {
            parsed = undefined; // malformed → every field ASK_USER
          }
          // PR-D closed vocabulary: every action is FILL(profile_key)/ASK_USER/
          // SKIP; raw values and unknown keys resolve to ASK_USER here.
          closedActions = parseClosedVocab(
            sentFields.map((f) => f.id),
            parsed,
            {
              profileKeys,
              fieldLabels: Object.fromEntries(sentFields.map((f) => [f.id, f.label]))
            }
          );
        }

        // Substitute FILL actions from the allowlist (never free text).
        for (const f of actionable) {
          const action = closedActions[f.id];
          if (!action) continue;
          if (action.kind === 'FILL') {
            const value = allow[action.profile_key];
            if (typeof value === 'string' && value.trim() !== '') {
              tier2Values[f.id] = value.trim();
            }
          }
          // ASK_USER / SKIP → the field stays unmapped; ASK_USER fields land
          // in the review payload via finalUnmapped (existing flow).
        }
        for (const [fieldId, value] of Object.entries(cacheHits)) {
          tier2Values[fieldId] = value;
        }

        // PR-F: record verified cache entries only for cacheable input types.
        for (const f of actionable) {
          const action = closedActions[f.id];
          if (action?.kind !== 'FILL') continue;
          const label = greenhouseLabel(f) || f.label || f.id;
          if (!FieldMappingCache.cacheable(f.type, label.toLowerCase())) continue;
          const key = fieldCacheKey(ats, label, f.type, '', '');
          fieldCache.recordVerified(key, action.profile_key, model);
        }
      }
      const tier2Mapped = Object.entries(tier2Values).map(([fieldId, value]) => {
        const field = scrape.fields.find((f) => f.id === fieldId)!;
        return { field, value, source: 'profile' as const };
      });
      const tier2Ids = new Set(Object.keys(tier2Values));
      const finalUnmapped = stillUnmapped.filter((f) => !tier2Ids.has(f.id));

      // ── TIER 2.5 (issue #506): the answer library's miss path ──
      // Questions nothing could answer get an AI-drafted answer (the owner's
      // full-auto policy A: including personal/legal facts) — typed by
      // question class, drafted ONLY from the stored profile + resume, no
      // invented facts (validated in answer-draft, not trusted to the
      // prompt). The draft FILLS the form — the gate stops only on what
      // drafting could not answer — persists into the library after use, and
      // every non-profile answer's source is logged. Signature / attestation
      // labels NEVER reach drafting: the AI never signs anything.
      const aiMapped: { field: FormField; value: string; source: 'ai-drafted' }[] = [];
      const draftedPayload: NonNullable<ReviewPayload['drafted']> = [];
      const answerSources: AnswerSourceEntry[] = [];
      // Issue #506: the review card's source annotation for the mapped fills
      // — the C.Q store and the answer library are distinct sources (store |
      // library), and a settings-store hit re-resolves with the SAME
      // precedence the fill used.
      const resolveMappedSource = (m: (typeof mapped)[number]): 'profile' | 'store' | 'library' => {
        if (m.source === 'cq') return 'store';
        if (m.source === 'learned') {
          const hit =
            this.deps.settingsLookup?.(m.field.label) ??
            this.deps.settingsLookup?.(greenhouseLabel(m.field));
          return hit != null && hit !== '' ? 'store' : 'library';
        }
        return 'profile';
      };
      for (const m of mapped) {
        const src = resolveMappedSource(m);
        if (src === 'profile') continue;
        answerSources.push({
          question: greenhouseLabel(m.field) || m.field.label || m.field.id,
          answer: m.value ?? '',
          source: src,
          evidence: []
        });
      }
      const draftCandidates = finalUnmapped.filter((f) => {
        if (f.type === 'file') return false;
        // dedicated flows own these — never drafted
        if (
          isCoverLetterField({
            id: f.id,
            label: f.label ?? '',
            nameAttr: f.nameAttr ?? '',
            ariaLabel: null,
            placeholder: null,
            type: f.type,
            options: []
          })
        ) {
          return false;
        }
        if (detectOtpField(f) || detectCaptchaField(f)) return false;
        return !isSignatureField(greenhouseLabel(f) || f.label || f.id);
      });
      if (draftCandidates.length > 0) {
        this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'answerDraft' });
        const rp = await this.deps.getResumeProfile?.().catch(() => null);
        const draftModel = resolveLocateModel(this.deps.locateModelPrefs?.() ?? {});
        const callLLM = this.deps.llmCall ?? makeLlmCall({ model: draftModel });
        const res = await draftAnswers(
          draftCandidates.map((f) => {
            const label = greenhouseLabel(f) || f.label || f.id;
            return {
              id: f.id,
              question: label,
              questionClass: classifyQuestion(label, f.options),
              options: f.options
            };
          }),
          { profile: profile as unknown as Record<string, unknown>, resumeText: rp?.text ?? '' },
          callLLM
        );
        const draftedById = new Map(res.drafts.map((d) => [d.id, d]));
        for (const f of draftCandidates) {
          const label = greenhouseLabel(f) || f.label || f.id;
          const d = draftedById.get(f.id);
          if (d) {
            aiMapped.push({ field: f, value: d.answer, source: 'ai-drafted' });
            draftedPayload.push({
              id: f.id,
              label,
              value: d.answer,
              options: f.options,
              evidence: d.evidence,
              ...(d.aiInferred ? { aiInferred: true } : {})
            });
            // Issue #515: the auto-learn holds ONLY when the draft is clean —
            // an AI-INFERRED contact fact (resume-sourced, profile silent)
            // never persists: a wrong learned pair poisons every future run.
            // And a draft that CONFLICTS with the owner's saved answer for
            // the same question is never learned silently — the
            // source-conflict flag goes to the journal instead.
            const conflictWith = conflictingSavedAnswer(
              this.deps.settingsLookup?.(label) ?? null,
              d.answer
            );
            if (conflictWith) {
              answerSources.push({
                question: label,
                answer: null,
                source: 'ai-drafted',
                evidence: [
                  `source conflict: your saved answer ("${conflictWith}") differs from the draft ("${d.answer.trim()}") — nothing was learned; edit at the review card`
                ]
              });
            } else if (!d.aiInferred) {
              // persist after use — the next form asking the same thing fills
              // from the library with no AI call and no gate
              this.deps.persistAnswer?.(label, d.answer);
            }
            answerSources.push({ question: label, answer: d.answer, source: 'ai-drafted', evidence: d.evidence });
          } else {
            // the draft declined or failed validation — the question stays
            // for the review card (graceful degradation, no wedge)
            answerSources.push({ question: label, answer: null, source: 'ai-drafted', evidence: [] });
          }
        }
        this.deps.onActivity?.({
          executionId: jobId,
          type: aiMapped.length > 0 ? 'tool_completed' : 'tool_failed',
          operation: 'answerDraft',
          detail:
            aiMapped.length > 0
              ? `${aiMapped.length} answer(s) drafted by AI from your profile/resume`
              : res.error ?? 'no answer could be drafted — the question stays for your review'
        });
      }

      let fillOk = false;
      // Item 3: Workday rerender probe — the virtualized DOM re-renders
      // between hops, so a just-scraped field can vanish before its fill.
      // One probe per job; the journal dedupes per step.
      let rerenderProbed = false;
      const workdayRow = fingerprintAts(row.url) === 'workday';
      // Tier 0 + Issue #158: deterministic fills (recipe-resolved and
      // semantic-resolver) join the fill set before any LLM-derived ones
      // (deterministic-first).
      const recipeMapped = Object.entries(recipeValues).map(([fieldId, value]) => {
        const field = scrape.fields.find((f) => f.id === fieldId)!;
        return { field, value, source: 'profile' as const };
      });
      const semanticMapped = Object.entries(semanticMappings).map(([fieldId, value]) => {
        const field = scrape.fields.find((f) => f.id === fieldId)!;
        return { field, value, source: 'profile' as const };
      });
      // The schema pre-pass claims join the fill set FIRST (playbook move 1):
      // only fields the page actually scraped (the schema is up front; the
      // page is the executor). A schema claim absent from the page is skipped.
      const schemaMapped = [...schemaPlanValues.entries()]
        .filter(([fieldId]) => scrape.fields.some((f) => f.id === fieldId))
        .map(([fieldId, value]) => {
          const field = scrape.fields.find((f) => f.id === fieldId)!;
          return { field, value, source: 'profile' as const };
        });
      const allMappedUnfiltered = [...schemaMapped, ...mapped, ...recipeMapped, ...semanticMapped, ...tier2Mapped, ...aiMapped];
      // Endurance find: the tiers overlap — recipe + resolver + LLM can map
      // the SAME field id, so allMapped carried duplicate entries and the
      // fill loop (and lastFillPlan) reported/filled the same field twice.
      // The fill loop's LAST tier wins on the page — keep exactly the final
      // entry per field id (page-truth), one fill per field.
      const lastById = new Map<string, (typeof allMappedUnfiltered)[number]>();
      for (const m of allMappedUnfiltered) lastById.set(m.field.id, m);
      const allMapped = allMappedUnfiltered.filter((m) => lastById.get(m.field.id) === m);
      const textFills = allMapped.filter((m) => m.value !== null && m.field.type !== 'file');
      // Issue #513: per-field fill outcomes — the review claims follow the
      // DOM, never the mapping. A field whose read-back never showed the
      // value is a MISSED fill: unclaimed, unanswered-required, reviewable.
      const fillMissed = new Map<string, string>();
      if (textFills.length > 0) {

        this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'fillFields' });
        for (const m of textFills) {
          if (checkCancel()) return; // v12 D3: cooperative cancel between steps
          const res = await fillOne(page, m.field.id, m.value as string, realism).catch(() => ({
            ok: false,
            reason: 'the fill threw'
          }));
          if (res.ok) {
            fillOk = true;
          } else {
            fillMissed.set(m.field.id, res.reason ?? 'the value did not land');
            if (workdayRow && !rerenderProbed) {
              rerenderProbed = true;
              this.deps.onActivity?.({
                executionId: jobId,
                type: 'tool_failed',
                operation: 'workdayRerenderProbe',
                detail: `rerender suspected: field "${m.field.id}" failed the fill (virtualized DOM may have re-rendered it away)`
              });
            }
          }
        }
      }

      if (checkCancel()) return; // v12 D3: last safe point before review/submit
      if (textFills.length > 0) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_completed',
          operation: 'fillFields',
          detail: `${textFills.length} field(s) filled`
        });
      }

      // ── Issue #123: form blockers ──
      // CAPTCHA (Part B): detect → try auto-solve via the user's own 2Captcha
      // account (issue #297) when a key is configured; on no key / solve
      // failure / timeout → the human-in-the-loop pause, exactly as before.
      const captchaField = scrape.fields.find((f) => detectCaptchaField(f));
      const captchaHtml = captchaField
        ? ''
        : await page
            .evaluate(() => document.documentElement.outerHTML)
            .catch(() => '');
      const captchaDetected = !!captchaField || detectCaptchaInHtml(String(captchaHtml));
      // The owner skip decision (r42, refines #472): an unsolvable captcha →
      // IGNORE the form, SKIP the job — the row transitions to `skipped` with
      // the reason (the captcha class + the evidence), the journal carries
      // it, and the run advances to the next job. No needs-you parking, no
      // tokenless submission. An UNDETERMINED class (no skip reason) keeps
      // the honest deferral — the flow continues.
      let captchaSkipReason: string | null = null;
      if (captchaDetected) {
        const solve = await this.tryAutoSolveCaptcha(jobId, page, String(captchaHtml));
        captchaSkipReason = solve.skipReason;
      }
      if (captchaSkipReason) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_failed',
          operation: 'captchaSkipped',
          detail: captchaSkipReason
        });
        applyStore.setState(jobId, 'skipped', captchaSkipReason);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }

      // OTP (Part A): if the form asks for a verification code, click a
      // "send code" control when present, poll the user's IMAP inbox, and
      // fill the code. Timeout → pause with the user-facing message.
      const otpField = scrape.fields.find((f) => detectOtpField(f));
      if (otpField && this.deps.fetchOtpMessages) {
        await this.clickSendCodeControl(page);
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'waiting_input',
          operation: 'otpPoll',
          detail: 'waiting for the verification code email'
        });
        const pollFn = this.deps.pollForOtp ?? pollForOtp;
        const result = await pollFn(
          { fetchMessages: () => this.deps.fetchOtpMessages!() },
          { timeoutMs: this.deps.otpTimeoutMs, senderHint: this.deps.otpSenderHint }
        );
        if (result.ok) {
          const otpFill = await fillOne(page, otpField.id, result.code).catch(() => ({ ok: false }));
          if (otpFill.ok) fillOk = true; // the OTP fill counts as progress
          this.deps.onActivity?.({
            executionId: jobId,
            type: otpFill.ok ? 'tool_completed' : 'tool_failed',
            operation: 'otpFill',
            detail: otpFill.ok ? 'verification code filled' : 'could not fill the code field'
          });
        } else {
          // result.reason is the user-facing message; the code/email content
          // is never included anywhere (privacy hard rule).
          await this.pauseForBlocker(jobId, 'otp-timeout', result.reason);
        }
      }

      // r42 resume tailoring: when the preference is on and the job
      // description is available, tailor the resume for THIS application —
      // the tailored document is what attaches and what the review gate
      // shows; the original file is never modified. ANY tailoring failure
      // (the LLM error, the no-invention violation, the write) → the
      // ORIGINAL resume attaches and the review payload notes the fallback.
      let attachResumePath = profile.resumePath;
      let tailoredResume: ReviewPayload['tailoredResume'] = undefined;
      if (
        attachResumePath &&
        this.deps.resumeTailoring?.() === true &&
        (row.jobDescription ?? '').trim() !== '' &&
        this.deps.getResumeProfile
      ) {
        this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'resumeTailoring' });
        const rp = await this.deps.getResumeProfile().catch(() => null);
        if (rp && rp.text.trim() !== '') {
          const res = await tailorResume(
            {
              title: rp.title,
              skills: rp.skills,
              summary: rp.summary,
              text: rp.text,
              contactLine: [rp.contactLine].filter(Boolean).join(''),
              jobDescription: row.jobDescription ?? '',
              jobTitle: row.title
            },
            (prompt) => this.deps.llmCall!(prompt)
          );
          if (res.ok && res.tailored) {
            try {
              const dir = join(tmpdir(), 'jobly-tailored-resumes');
              fs.mkdirSync(dir, { recursive: true });
              const outPath = join(dir, `${jobId}-tailored.docx`);
              fs.writeFileSync(
                outPath,
                buildDocx({
                  contactLine: rp.contactLine,
                  title: rp.title,
                  summary: res.tailored.summary,
                  sections: res.tailored.sections
                })
              );
              attachResumePath = outPath;
              tailoredResume = {
                mode: 'tailored',
                note: `Resume tailored for this application (${row.title}) — the original file is untouched.`
              };
              this.deps.onActivity?.({
                executionId: jobId,
                type: 'tool_completed',
                operation: 'resumeTailoring',
                detail: 'the tailored resume generated and attached for review'
              });
            } catch (err) {
              tailoredResume = {
                mode: 'original',
                note: `Resume tailoring failed (${String((err as Error).message ?? err)}) — the ORIGINAL resume attaches.`
              };
            }
          } else {
            tailoredResume = {
              mode: 'original',
              note: `Resume tailoring failed (${res.error ?? 'unknown'}) — the ORIGINAL resume attaches.`
            };
            this.deps.onActivity?.({
              executionId: jobId,
              type: 'tool_failed',
              operation: 'resumeTailoring',
              detail: tailoredResume.note
            });
          }
        } else {
          tailoredResume = {
            mode: 'original',
            note: 'Resume tailoring skipped — the parsed resume text is unavailable.'
          };
        }
      }

      if (profile.resumePath) {
        this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'attachResume' });
        const attach = await attachResume(page, attachResumePath, profile.coverLetterPath).catch(
          () => ({ attached: false, resumeInputPresent: false })
        );
        if (attach.attached) {

          this.deps.onActivity?.({ executionId: jobId, type: 'tool_completed', operation: 'attachResume' });
        } else if (attach.resumeInputPresent) {
          // Issue #186: a provided resume that never attached is a REAL
          // failure — the form has (or had) a required resume field and the
          // application would go out without it. Fail the job loudly instead
          // of continuing silently to review.
          const reason = 'Resume could not be attached to this form — attach it manually and retry';
          this.deps.onActivity?.({
            executionId: jobId,
            type: 'tool_failed',
            operation: 'attachResume',
            detail: reason
          });
          applyStore.setState(jobId, 'failed', 'Resume not attached — no file input accepted it. Retry, or attach it manually in the review browser.');
          this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
          return;
        } else {
          // No resume-typed file input exists on the page (e.g. a
          // cover-letter-only form, issue #185): nothing to attach to, and
          // #186's loud failure must not fire for a form that never asked
          // for a resume. Cover-letter fields (if any) are surfaced below.
          this.deps.onActivity?.({
            executionId: jobId,
            type: 'tool_completed',
            operation: 'attachResume',
            detail: 'no resume file input on this form — nothing to attach'
          });
        }
      }

      // Issue #185: cover-letter fields are never silently empty. When the
      // profile HAS a cover letter it already attached via attachResume();
      // when not, the field is surfaced in the review payload and narrated —
      // silence was the bug.
      const coverLetterFields = scrape.fields.filter(
        (f) =>
          (f.type === 'file' || f.type === 'textarea') &&
          isCoverLetterField({
            id: f.id,
            label: f.label ?? '',
            nameAttr: f.nameAttr ?? '',
            ariaLabel: null,
            placeholder: null,
            type: f.type,
            options: []
          })
      );
      if (coverLetterFields.length > 0 && !profile.coverLetterPath) {
        const note = 'cover letter skipped — no content (add one in your resume folder or fill it during review)';
        for (const f of coverLetterFields) {
          if (!finalUnmapped.some((u) => u.id === f.id) && !mapped.some((m) => m.field.id === f.id)) {
            finalUnmapped.push(f);
          }
        }
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_failed',
          operation: 'attachCoverLetter',
          detail: note
        });
      }

      const screenshot = await captureReviewScreenshot(page);
      if (!screenshot) {
        // Issue #432: a missing review screenshot must never be silent — the
        // reviewer is about to approve a REAL submission and needs evidence.
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_failed',
          operation: 'formScreenshot',
          detail: 'form screenshot unavailable — review the field list instead'
        });
      }
      // Issue #431: name the form target — the page (URL + title) the scraped
      // form came from. A wrong-form fill (r16: a job board's newsletter box)
      // must be obvious to the operator at the review gate, not silent.
      const pageTitle = await page
        .evaluate(() => document.title)
        .then((t) => String(t ?? ''))
        .catch(() => '');
      // Issue #187 + #513: aggregate the required questions nothing could
      // answer — every tier's LANDED fill counts as answered (a mapped fill
      // whose value never landed is a miss, not an answer); the misses are
      // the review's "unanswered required" list.
      const answeredIds = new Set(
        allMapped.filter((m) => !fillMissed.has(m.field.id)).map((m) => m.field.id)
      );
      const unansweredRequired = unansweredRequiredFields(scrape.fields, answeredIds);
      const draftedIds = new Set(draftedPayload.map((d) => d.id));
      // Fill-coverage capture (follow-up): the scraped fields found, and the
      // subset actually filled (landed values), recorded for the journal.
      const scrapedFieldIds = scrape.fields.map((f) => f.id);
      const filledIds = scrapedFieldIds.filter((id) => answeredIds.has(id));
      this.coverage.set(jobId, computeFillCoverage(scrape.fields.length, filledIds, scrape.fields));
      // Issue #513: the mapped fills whose value never landed lose their
      // claim — the card shows them as unanswered questions (fillable at
      // review), never as filled.
      const missedMapped = mapped.filter((m) => fillMissed.has(m.field.id));
      const payload: ReviewPayload = {
        jobId,
        fields: mapped
          .filter((m) => !fillMissed.has(m.field.id))
          .map((m) => ({
            key: m.field.id,
            label: greenhouseLabel(m.field),
            value: m.value ?? '',
            source: resolveMappedSource(m)
          })),
        unmapped: [
          ...finalUnmapped
            // Issue #506: a drafted question left the unmapped section — it
            // renders in the drafted block (pre-filled), and the full-auto
            // gate's askUserLabels must not stop on it anymore.
            .filter((f) => !draftedIds.has(f.id))
            .map((f) => ({
              id: f.id,
              label: greenhouseLabel(f) || f.id,
              // Issue #432: option values belong on the choices, not the label.
              options: f.options
            })),
          ...missedMapped
            .filter((m) => !finalUnmapped.some((f) => f.id === m.field.id))
            .map((m) => ({
              id: m.field.id,
              label: greenhouseLabel(m.field) || m.field.label || m.field.id,
              options: m.field.options
            }))
        ],
        screenshot,
        unansweredRequired,
        // Issue #157: memory-derived company context, shown in the review
        // panel so the user sees what the agent knows before submitting.
        companyContext: companyContext || null,
        formTarget: { url: page.url(), title: pageTitle },
        tailoredResume,
        drafted: draftedPayload
      };
      if (unansweredRequired.length > 0) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'waiting_input',
          operation: 'unansweredRequired',
          detail: formatUnansweredRequired(unansweredRequired)
        });
      }
      if (finalUnmapped.length > 0 && !fillOk) {
        applyStore.setState(jobId, 'failed', 'could not fill any fields');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
      // r18 re-drive (#434): persist exactly what this run filled so doSubmit
      // can rebuild the reviewed form when the page handle dies across the
      // review pause (sidecar restart, navigation). The re-drive replays THIS
      // plan — the same payload the user reviewed — never a fresh scrape.
      this.lastFillPlan = {
        url: row.url,
        fields: allMapped
          .filter((m) => m.value !== null && m.field.type !== 'file')
          .map((m) => ({ id: m.field.id, value: m.value as string })),
        resumePath: profile.resumePath ?? null,
        coverLetterPath: profile.coverLetterPath ?? null,
        resumeFieldId: scrape.fields.find((f) => f.type === 'file')?.id ?? null,
        requiredIds: scrape.fields.filter((f) => f.required).map((f) => f.id),
        reviewIds: [
          ...payload.fields.map((f) => f.key),
          ...payload.unmapped.map((u) => u.id),
          ...draftedPayload.map((d) => d.id)
        ]
      };
      // Issue #506: the answer-source log — the journal reads the source of
      // every non-profile answer (store | library | ai-drafted + evidence).
      if (answerSources.length > 0) {
        this.deps.onAnswerSources?.(jobId, answerSources);
      }
      applyStore.setState(jobId, 'awaiting-review');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));

      this.deps.onActivity?.({
        executionId: jobId,
        type: 'waiting_input',
        operation: 'processJob',
        detail: 'Paused for your review'
      });
      this.deps.onReview(payload);
    } catch (err) {
      // v8 QA: failures here (browser launch, navigation) were swallowed —
      // zero console errors and no chat narration, so the user only saw a bare
      // "Failed" row. Log to the main-process console AND narrate into chat.
      const message = String((err as Error).message ?? err);
      console.error(`[apply-agent] job ${jobId} failed:`, message);
      // v12 D3: a cancelled row keeps its terminal state — a trailing
      // rejection (e.g. from a page op racing the cancel) must not override it.
      if (applyStore.getByJobId(jobId)?.state === 'cancelled') {
        this.cancelRequested.delete(jobId);
        return;
      }

      this.deps.onActivity?.({ executionId: jobId, type: 'failed', operation: 'processJob', detail: message });
      // Issue #112 defect 5: the row's error is user-facing — store the
      // friendly mapping, never the raw Playwright/stack string (raw detail
      // is already logged above).
      applyStore.setState(jobId, 'failed', friendlyFailure(message));
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      this.checkFailureBreaker(friendlyFailure(message));
    } finally {
      this.currentJobId = null;
    }
  }

  /** User approved — fill the review answers in, then click submit. */
  submit(jobId: string, answers: Record<string, string> = {}): Promise<void> {
    return this.singleFlight(() => this.doSubmit(jobId, answers));
  }

  /**
   * Issue #123 human-in-the-loop pause: notify the UI (modal) and wait until
   * resolveBlocker is called (user solved the CAPTCHA / checked their inbox).
   * Never times out on its own — the user is in control.
   */
  private async pauseForBlocker(
    jobId: string,
    kind: 'captcha' | 'otp-timeout',
    message: string
  ): Promise<void> {
    this.deps.onActivity?.({
      executionId: jobId,
      type: 'waiting_input',
      operation: kind === 'captcha' ? 'captchaPause' : 'otpTimeoutPause',
      detail: message
    });
    this.deps.onBlocker?.(jobId, { kind, message });
    const resolver = this.deps.resolveBlocker;
    if (!resolver) return; // no UI wired (tests/headless) — do not hang
    await new Promise<void>((resolve) => {
      this.blockerWaiters.set(jobId, resolve);
    });
  }

  private blockerWaiters = new Map<string, () => void>();

  /**
   * Issue #297: attempt an automated solve of the detected CAPTCHA via the
   * user's own 2Captcha account. Returns { solved, skipReason }: solved=true
   * when a token was obtained AND injected; solved=false with a skipReason
   * when the captcha is CONFIRMED unsolvable (the owner skip decision, r42 —
   * the caller skips the job with this reason); solved=false with a NULL
   * skipReason when the outcome is undetermined (no widget extractable — the
   * r23 proceed path; the ambiguous class — the r31 deferral), and the
   * caller proceeds exactly as before. The skip reason carries the captcha
   * class + the attempt count + the scrubbed evidence (the API key never
   * reaches any surface).
   */
  private async tryAutoSolveCaptcha(
    jobId: string,
    page: DriverPage,
    html: string
  ): Promise<{ solved: boolean; skipReason: string | null }> {
    const apiKey = this.deps.captchaApiKey?.() ?? null;
    const htmlWidget = extractCaptchaWidget(html);
    // Field-detected captcha without extractable widget markup: try the common
    // h-captcha textarea case with the page url only (2Captcha needs a sitekey;
    // without one we cannot submit → fallback).
    const widget =
      htmlWidget ??
      (html ? null : await page.evaluate(() => document.documentElement.outerHTML).then((h) => extractCaptchaWidget(String(h))).catch(() => null));
    if (!widget) {
      // r23 (#457 follow-ups): NEVER bail silently — record the explicit
      // no-widget verdict naming every variant that was checked, so the job
      // log shows WHY no solver ran (r23b: a render with no config blob and
      // no api.js render param bailed silently for ~19s). The owner skip
      // decision (r42): with NO solver key the captcha is unsolvable by
      // construction even widget-less — skip on the detection evidence; WITH
      // a key the r23 proceed path stands (the tokenless click, the evidence
      // verdict judges).
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_failed',
        operation: 'captchaWidgetNotFound',
        detail:
          'no captcha widget found in this render — checked: data-sitekey, grecaptcha.render, config-blob sitekey, api.js/enterprise.js render param, widget-iframe k= parameter'
      });
      if (!apiKey) {
        return {
          solved: false,
          skipReason: formatCaptchaSkipReason({
            host: page.url(),
            widget: null,
            cause: 'unsolvable: no solver key configured and no widget class extractable'
          })
        };
      }
      return { solved: false, skipReason: null };
    }
    // r32: a token already sits in the live response field (the fill-time
    // solve landed) — never re-solve at submit time (a second 2Captcha job
    // would stall the submit 60-180s and pay twice for the same widget). A
    // fresh page / re-drive starts empty and re-solves normally.
    if (await hasInjectedCaptchaToken(page, widget.kind)) return { solved: true, skipReason: null };
    // r32 (r25b #434): the per-ATS job-class override — a known-ATS flavor
    // PINS the job class (the r21diag measurement: the widget class is
    // per-site constant), bypassing the render-evidence refusal when the
    // render provides no class evidence. The pin resets any inferred class
    // flags and applies the table entry; flavors with no table entry keep
    // the honest no-guess refusal below (the render-evidence detection stays
    // the fallback for unknown flavors).
    const ats = fingerprintAts(
      this.destinationUrl(jobId) ?? this.deps.applyStore.getByJobId(jobId)?.url ?? ''
    );
    const classOverride = ATS_CAPTCHA_CLASS_OVERRIDES[ats];
    const pinned = classOverride
      ? { ...widget, recaptchaV3: undefined, checkbox: undefined, ...classOverride }
      : widget;
    // r31 (r21-diag #434): the AMBIGUOUS enterprise class — the widget
    // exists (the config blob) but its class is undetermined at THIS render
    // (the lazy checkbox has not rendered — no anchor — and there is no
    // action/min_score config). The old inference submitted a v3 score job
    // here and the workers burned ~157-180s before
    // ERROR_CAPTCHA_UNSOLVABLE. Never guess: defer — the submit-flow
    // extraction re-classifies once the widget actually renders (the anchor
    // checkbox appears only in the submit flow, measured). r32: this
    // refusal now fires ONLY for flavors without an override-table entry.
    if (pinned.kind === 'recaptcha' && pinned.enterprise && !pinned.checkbox && pinned.recaptchaV3 !== true) {
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_failed',
        operation: 'captchaClassDeferred',
        detail:
          'enterprise recaptcha widget with no class evidence in this render (no anchor checkbox, no action/min_score config) and no per-ATS class override — the solve is deferred to the submit flow, where the lazy render may expose the widget class'
      });
      return { solved: false, skipReason: null };
    }
    // r42: THE SOLVER CHAIN — the local OhMyCaptcha (self-hosted, free) FIRST
    // (at most one attempt; JOBLY_CAPTCHA_SOLVER_URL unset → the local leg is
    // skipped entirely) → the 2Captcha account (the paid fallback) → both
    // failing produces the skip reason (the owner skip decision, r42: the
    // #489 skip-and-advance, unchanged). The solved token is injected inside
    // the chain (the same injection point as before) and the budget split is
    // reported through onCaptchaSolved.
    const chain = await solveCaptchaChain({
      widget: pinned,
      page: page as never,
      solverUrl: this.deps.ohmySolverUrl?.() ?? null,
      twoCaptchaKey: apiKey,
      solveTwoCaptcha: async () => {
        const pageUrl = page.url();
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_call',
          operation: 'captchaSolve',
          detail: '2Captcha auto-solve started (the local solver did not produce a token)'
        });
        // r18: the solver's own default is 240s — the explicit deadline here
        // overrode the bump on every production call until r18 fixed it.
        const token = await solveCaptcha({
          apiKey: apiKey!,
          kind: pinned.kind,
          sitekey: pinned.sitekey,
          pageUrl,
          recaptchaV3: pinned.recaptchaV3 === true,
          enterprise: pinned.enterprise === true,
          checkbox: pinned.checkbox === true,
          action: pinned.action,
          deadlineMs: this.deps.captchaSolverOptions?.deadlineMs,
          pollIntervalMs: this.deps.captchaSolverOptions?.pollIntervalMs
        });
        return token;
      },
      pollIntervalMs: this.deps.captchaSolverOptions?.pollIntervalMs,
      deadlineMs: this.deps.captchaSolverOptions?.deadlineMs ?? 180_000
    });
    if (chain.solved) {
      const via = chain.solver === 'local' ? 'the local OhMyCaptcha solver (self-hosted, free)' : '2Captcha';
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_completed',
        operation: 'captchaSolve',
        detail: `CAPTCHA solved automatically via ${via}`
      });
      this.deps.onCaptchaSolved?.(chain.solver as 'local' | '2captcha', jobId);
      return { solved: true, skipReason: null };
    }
    return {
      solved: false,
      skipReason: formatCaptchaSkipReason({
        host: page.url(),
        widget: pinned,
        cause: chain.skipReason ?? 'captcha unsolvable'
      })
    };
  }

  /** User clicked Continue in the blocker modal — release the paused run. */
  continueJob(jobId: string): void {
    // Issue #248 run-level breaker: Continue re-queues the paused rows and
    // lifts the trip so future (different) failures can still run. Stop is
    // the existing cancel-all path (paused → cancelled via Stop below).
    if (jobId === 'run') {
      this.breakerTripped = false;
      try {
        const resumed = this.deps.applyStore.resumePaused();
        for (const resumedJobId of resumed) {
          this.deps.onStateChange(resumedJobId, 'queued', this.deps.applyStore.getByJobId(resumedJobId));
        }
        if (resumed.length > 0) this.processNextQueued();
      } catch {
        // store closed — nothing to resume
      }
      return;
    }
    const resolve = this.blockerWaiters.get(jobId);
    if (resolve) {
      this.blockerWaiters.delete(jobId);
      resolve();
    }
  }

  /** Click a "Send code"-type control if the form has one (best-effort). */
  private async clickSendCodeControl(page: Page): Promise<void> {
    const clicked = await page
      .evaluate(() => {
        const re = /(?:send|get|resend)[\s_-]?(?:\w+\s)?(?:code|otp)/i;
        const btn = Array.from(
          document.querySelectorAll('button, a, input[type="button"]')
        ).find((b) => re.test((b.textContent ?? (b as HTMLInputElement).value ?? '').trim()));
        if (!btn) return false;
        (btn as HTMLElement).click();
        return true;
      })
      .catch(() => false);
    if (clicked) {
      await page.waitForTimeout(1_000);
    }
  }

  /**
   * r18 re-drive (#434): rebuild the reviewed form when the submit handle
   * went stale across the review pause. Re-opens the recorded URL, waits for
   * form readiness, and replays the persisted fill plan (mapped fields +
   * resume/cover-letter) so the submission goes out with exactly the payload
   * the user reviewed. Throws on any recovery failure — the caller fails the
   * row honestly rather than submitting an incomplete form.
   */
  private async recoverSubmitPage(jobId: string, url: string): Promise<DriverPage> {
    this.deps.onActivity?.({
      executionId: jobId,
      type: 'waiting_input',
      operation: 'submitRedrive',
      detail: 'the review page handle went stale — re-opening the form to re-drive the approved submission'
    });
    const page = await this.pageForJob();
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: this.deps.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS
    });
    // The re-drive's destination — the same url the run originally landed on
    // (the per-ATS attribution stays the real ATS, never the listing).
    this.destinationUrls.set(jobId, page.url());
    const ready = await waitForFormReady(page, { url });
    if (!ready.ok) {
      throw new Error(`the form did not reload at ${url} (${ready.error})`);
    }
    const plan = this.lastFillPlan;
    if (plan) {
      let refillFailures = 0;
      for (const f of plan.fields) {
        const res = await fillOne(page, f.id, f.value).catch(() => ({ ok: false }));
        if (!res.ok) refillFailures++;
      }
      if (plan.resumePath) {
        await attachResume(page, plan.resumePath, plan.coverLetterPath ?? undefined).catch(
          () => ({ attached: false, resumeInputPresent: false })
        );
      }
      if (refillFailures > 0) {
        throw new Error(
          `could not refill ${refillFailures} recorded field(s) — refusing to submit an incomplete form`
        );
      }
    }
    return page;
  }

  private async doSubmit(jobId: string, answers: Record<string, string>): Promise<void> {
    const { applyStore } = this.deps;
    // Issue #558 §3 (PR-2): the stop-latch is checked BEFORE every submit —
    // a run stopped after the review gate (post-line-2068 safe point) but
    // before the click must NOT fire the submit. Refuse without clicking.
    if (this.runStopped) {
      throw new Error(`run stopped — submit refused for ${jobId} without clicking`);
    }
    const row = applyStore.getByJobId(jobId);
    // PR-A §5: pre-submit CAS — the last gate before the submit click, checked
    // BEFORE the awaiting-review guard: on an epoch mismatch (a stop raced the
    // review) the row may already be cancelled and the caller must see the CAS
    // rejection, not a generic state error. Abort WITHOUT clicking.
    if (applyStore.controlArmed() && row) {
      const cas = applyStore.casPreSubmit(jobId, this.claimedEpoch ?? row.epoch ?? 0);
      if (!cas.ok) {
        throw new Error(`pre-submit CAS lost for ${jobId} (epoch moved or state changed) — submit aborted without clicking`);
      }
    }
    if (!row || row.state !== 'awaiting-review') {
      throw new Error(`job ${jobId} is not awaiting review`);
    }
    let page = this.page;
    // r18 re-drive (#434): the review pause can outlive the page handle (a
    // sidecar restart, a navigation) — the old behavior failed the row with
    // "agent page closed" / "navigated away" AFTER the user had already
    // approved, which is the worst outcome. The handle going stale is now a
    // RECOVERY: re-open the recorded URL, wait for form readiness, and replay
    // the recorded fill plan (exactly the payload the user reviewed) before
    // the review answers. The #23 security invariant is preserved — the
    // clicked form is rebuilt from the reviewed payload on a page the agent
    // navigated itself, never on a stranger page.
    if (!page || page.isClosed() || !agentWindowMatchesJob(page.url(), row.url)) {
      // Recovery requires the recorded fill plan — without it the form cannot
      // be rebuilt from the reviewed payload, and the #23 refusal stands.
      if (!this.lastFillPlan || this.lastFillPlan.url !== row.url) {
        const closed = !page || page.isClosed();
        applyStore.setState(
          jobId,
          'failed',
          closed ? 'agent page closed — retry to reload the form' : 'agent window navigated away — retry to reload the form'
        );
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        throw new Error(
          closed
            ? `agent page is no longer open for ${jobId} — refusing to submit`
            : `agent window is no longer on ${row.url} — refusing to submit`
        );
      }
      try {
        page = await this.recoverSubmitPage(jobId, row.url);
      } catch (err) {
        const message = String((err as Error).message ?? err);
        applyStore.setState(jobId, 'failed', friendlyFailure(message));
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        throw new Error(`submit re-drive failed for ${jobId}: ${message}`);
      }
    }
    // PR-F: screenshot cap is per-run — one LadderState shared by every
    // fillWithReadback call in this submit pass.
    const ladderState: LadderState = { screenshots: [] };
    // Issue #32 (features-6): the user may have typed answers for questions
    // the agent couldn't map. Fill them into the live form before clicking
    // submit — "Remember" alone must never imply "will be applied this time",
    // and a required question left blank would submit anyway.
    const reviewAnswersAll = Object.entries(answers)
      .filter(([id, value]) => typeof value === 'string' && value.trim() !== '')
      .map(([id, value]) => ({ id, value: value.trim() }));
    // r38 #479 (CRITICAL): the answer set is bounded to the CURRENT row — the
    // plan's fill ids + this row's review-payload ids. The review dialog's
    // typed answers previously leaked across jobs in continuous mode (r38:
    // job 1's choice answers — "YesNoNoMicrosoft Excel…" — materialized in
    // job 2's email field at the re-drive), one applicant's PII materializing
    // in another employer's form. Cross-job answer ids are dropped HERE, at
    // the honest boundary, even if a UI regression ever leaks them again.
    // A plan-less submit (no park this run) cannot be bounded — behavior
    // unchanged there.
    const ownedAnswerIds = new Set<string>([
      ...(this.lastFillPlan?.fields ?? []).map((f) => f.id),
      ...(this.lastFillPlan?.reviewIds ?? []),
      ...(this.lastFillPlan?.requiredIds ?? [])
    ]);
    const reviewAnswers =
      ownedAnswerIds.size > 0
        ? reviewAnswersAll.filter((a) => ownedAnswerIds.has(a.id))
        : reviewAnswersAll;
    // r19 gate semantics: only genuinely missing REQUIRED answers refuse.
    // A required field with neither a recorded fill nor a supplied answer is
    // genuinely missing — refuse before any click. Supplied-but-failed
    // answers are partitioned after the retry pass below: a REQUIRED field's
    // failed answer refuses (the data the user supplied did not land); an
    // OPTIONAL field's failed answer is narrated and the submission proceeds —
    // r19: optional widget answers (managed autocomplete, choice radios)
    // blocked whole submissions on infrastructure failures.
    const requiredIds = this.lastFillPlan?.requiredIds ?? [];
    if (requiredIds.length > 0) {
      const covered = new Set<string>([
        ...reviewAnswers.map((a) => a.id),
        ...(this.lastFillPlan?.fields ?? []).map((f) => f.id)
      ]);
      // r20 (#434): the resume ATTACHMENT satisfies the resume requirement —
      // the plan's resumePath IS its answer. Ashby's resume field scrapes
      // with a text-ish type (not 'file'), so match the requirement by ID
      // instead of relying on the scraped type. (Live-measured r20c: the
      // type-based lookup missed → the gate refused a fully-prepared form.)
      if (this.lastFillPlan?.resumePath) {
        for (const rid of requiredIds) {
          // r7 canary (r38 follow-up): the Recruitee family names its resume
          // file field `candidate.cv` — a genuinely-attached resume (the plan's
          // resumePath) must cover it too, else the gate refuses a fully
          // prepared form with "candidate.cv have no answer" (measured live:
          // the FileList held the real PDF while the verdict fired).
          if (/resume|cv/i.test(rid)) covered.add(rid);
        }
      }
      const missing = requiredIds.filter((id) => !covered.has(id));
      if (missing.length > 0) {
        applyStore.setState(
          jobId,
          'failed',
          `needs-human: required field(s) ${missing.join(', ')} have no answer`
        );
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        throw new Error(`needs-human: required field(s) ${missing.join(', ')} unanswered`);
      }
    }
    if (reviewAnswers.length > 0) {
      // TIER 3 (PR-F): every fill goes through the deterministic DOM-readback
      // ladder — readback verify after each fill, occlusion check, retry
      // ladder (click+type → insertText → native setter), screenshots last
      // and capped. Replaces the screenshot/vision retry; the LLM/Vision
      // layer (llm-mapper) stays for field MAPPING only.
      const results: FillResult[] = [];
      for (const { id, value } of reviewAnswers) {
        const res = await fillWithReadback(page, id, value, ladderState).catch(() => ({ ok: false }));
        results.push({ id, ok: res.ok, reason: res.reason });
      }
      const firstPass = planTier3Retry(results, 1);
      if (firstPass.retry.length > 0) {

        const retryResults: FillResult[] = [];
        for (const r of firstPass.retry) {
          const value = reviewAnswers.find((a) => a.id === r.id)?.value ?? '';
          const res = await fillWithReadback(page, r.id, value, ladderState).catch(() => ({ ok: false }));
          retryResults.push({ id: r.id, ok: res.ok, reason: res.reason ?? r.error });
        }
        const secondPass = planTier3Retry(retryResults, 2);
        if (secondPass.needsHuman) {
          const ids = secondPass
            ? retryResults.filter((r) => !r.ok).map((r) => r.id)
            : [];
          const failedRequired = ids.filter((id) => requiredIds.includes(id));
          const failedOptional = ids.filter((id) => !requiredIds.includes(id));
          if (failedOptional.length > 0) {
            // r19: an OPTIONAL answer the user supplied could not be filled —
            // narrate it and proceed; refusing would block the submission on
            // an infrastructure failure, not on the user's data.
            this.deps.onActivity?.({
              executionId: jobId,
              type: 'tool_failed',
              operation: 'reviewAnswerFill',
              detail: `optional answer(s) could not be filled: ${failedOptional.join(', ')} — submitting without them`
            });
          }
          if (failedRequired.length > 0) {
            const detail = failedRequired
              .map((fid) => retryResults.find((r) => r.id === fid)?.reason ?? '')
              .filter(Boolean)
              .join('; ');
            applyStore.setState(
              jobId,
              'failed',
              `needs-human: could not fill required field(s) ${failedRequired.join(', ')} after retry${detail ? ` (${detail})` : ''}`
            );
            this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
            throw new Error(`needs-human: fields ${failedRequired.join(', ')} still failed after one retry`);
          }
        }
      }
    }
    this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'submitApplication' });
    // Canary r8 (r27 #463): the DRIFT SWEEP — the final readback over ALL the
    // filled fields immediately before the submit click. The later fills'
    // re-renders can revert the earlier radio/checkbox commits (measured
    // live: the FIRST yes/no radio held at its fill, unchecked at the submit
    // — six gate attempts, reproduced, even pre-verified checked right
    // before the click). The sweep probes every expected field and re-fills
    // whatever drifted through the SAME primitives; the state-aware drives
    // no-op on held fields, so a clean form costs one probe per field. The
    // REQUIRED_EMPTY check below then judges the POST-sweep state — the
    // honest verdict on what actually holds (a drift the sweep cannot fix
    // refuses there, on the required ids; optional drift is narrated).
    {
      const sweepMap = new Map<string, string>();
      for (const f of this.lastFillPlan?.fields ?? []) sweepMap.set(f.id, f.value);
      for (const a of reviewAnswers) sweepMap.set(a.id, a.value); // the user-confirmed intent wins
      const sweepExpected = [...sweepMap.entries()].map(([id, value]) => ({ id, value }));
      if (sweepExpected.length > 0) {
        const sweep = await driftSweep(page as never, sweepExpected, ladderState);
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_completed',
          operation: 'driftSweep',
          detail:
            sweep.drifted.length > 0
              ? `drift detected and re-driven: ${sweep.drifted.join(', ')}`
              : 'no drift — every field holds'
        });
      }
    }
    // #451 (r20d): a REQUIRED field empty on the LIVE form is a hard refusal
    // BEFORE the click — the managed-widget drive can report success while
    // the value did not stick (r20: the location was empty on the real form
    // and Ashby never accepted the POST). Field-ID-based, read from the DOM,
    // over the scraped REQUIRED ids (label-declared required included);
    // resume ids are covered by attachment (#449's rigor). OPTIONAL answers
    // never refuse here — the r19 gate semantics (infrastructure failures on
    // optional answers are narrated, and the post-submit evidence verdict is
    // the honesty layer for what actually posted). The ladder's report and
    // the live DOM disagree — the DOM wins.
    const idsToCheck = requiredIds.filter(
      (id) => !(this.lastFillPlan?.resumePath && /resume/i.test(id))
    );
    if (idsToCheck.length > 0) {
      const empties = (await Promise.resolve(
        page.evaluate(REQUIRED_EMPTY_SCRIPT, { kind: 'requiredEmpty', ids: idsToCheck })
      ).catch(() => null)) as string[] | null;
      if (empties && empties.length > 0) {
        applyStore.setState(
          jobId,
          'failed',
          `needs-human: required field(s) ${empties.join(', ')} are empty on the live form — not submitting`
        );
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
    }
    // r31 (r21-diag #434): the enterprise checkbox renders LAZILY at submit
    // time (measured: grecaptcha.enterprise.execute outside the submit flow
    // throws "No reCAPTCHA clients exist.") — the classification/extraction
    // runs HERE, in the submit flow, while the rendered anchor is actually
    // present. No widget in the submit render → no solve attempt (the plain
    // v3 / invisible cases already resolved at fill time).
    // Issue #508 (QA r44): the SITEKEY-LESS hCaptcha ENCLAVE gates the submit
    // even with NO 2Captcha key configured — the local solver may still solve
    // it, and if no solver can, the row SKIPS with "hCaptcha token not
    // obtained" (the chain's failsafe). Never the r44 tokenless click.
    // The extraction must survive pages without an evaluate surface (the
    // PR-C fake and other minimal doubles): page.evaluate can throw
    // SYNCHRONOUSLY ('not a function') before .catch attaches — guard the
    // surface, and treat an unreadable render as no widget (the click
    // proceeds; the evidence verdict judges, as before this gate existed).
    const submitHtml =
      typeof (page as { evaluate?: unknown }).evaluate === 'function'
        ? await page
            .evaluate(() => document.documentElement.outerHTML)
            .catch(() => '')
        : '';
    const submitWidget = extractCaptchaWidget(String(submitHtml));
    if (
      submitWidget &&
      (this.deps.captchaApiKey?.() || isSitekeylessHCaptchaEnclave(submitWidget))
    ) {
      // The owner skip decision (r42): a CONFIRMED unsolvable captcha at
      // submit time (the lazy-rendered widget classified, the solver
      // failed) → skip the row with the reason — never a tokenless click
      // into a form that will reject it.
      const solve = await this.tryAutoSolveCaptcha(jobId, page, String(submitHtml));
      if (!solve.solved && solve.skipReason) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_failed',
          operation: 'captchaSkipped',
          detail: solve.skipReason
        });
        applyStore.setState(jobId, 'skipped', solve.skipReason);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
    }
    // Issue #558 §3 (PR-3) — PRE-SUBMIT VERIFY: the configured resume must be
    // present AND the live form's page title must match the row's job title.
    // A mismatch → skip as `form_mismatch` (never a blind click onto the wrong
    // posting). Lenient: a generic/unknown page title is not a mismatch.
    {
      // Guard: some test doubles expose no evaluate — default to a blank title
      // (never a false form_mismatch).
      const formTitle =
        typeof (page as { evaluate?: unknown }).evaluate === 'function'
          ? await page
              .evaluate(() => document.title)
              .then((t) => String(t ?? ''))
              .catch(() => '')
          : '';
      const resumePath = this.lastFillPlan?.resumePath ?? null;
      const resumeExists = resumePath ? fs.existsSync(resumePath) : true;
      const verify = preSubmitVerify({
        formTitle,
        rowTitle: row?.title ?? '',
        resumePath,
        resumeExists
      });
      if (!verify.ok) {
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_failed',
          operation: 'preSubmitVerify',
          detail: verify.reason
        });
        applyStore.setState(jobId, 'skipped', verify.reason);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
    }
    const preClickUrl = page.url();
    // Round-43 (#463 verify): capture the submit window's POST responses —
    // the DOM verdict alone left the cbs APAC row unverifiable (the ledger
    // said unknown-submit with no network facts to read). The captured POSTs
    // ride BESIDE the DOM verdict — the DOM stays the decider.
    const submitPosts: Array<{ url: string; status: number }> = [];
    const onResponse = (res: unknown): void => {
      try {
        if (submitPosts.length >= 50) return; // bound the buffer — format caps at 3
        const r = res as { url(): string; status(): number; request(): { method(): string } };
        if (String(r.request?.()?.method?.() ?? '').toUpperCase() !== 'POST') return;
        submitPosts.push({ url: r.url(), status: r.status() });
      } catch {
        // response object already released — skip
      }
    };
    if (typeof (page as { on?: unknown }).on === 'function') {
      (page as { on: (e: string, l: never) => unknown }).on('response', onResponse as never);
    }
    try {
      let clicked: { ok: boolean; error?: string };
      try {
        clicked = await clickSubmit(page);
      } catch (err) {
        clicked = { ok: false, error: String((err as Error).message ?? err) };
      }
      if (!clicked.ok) {
        applyStore.setState(jobId, 'failed', clicked.error ?? 'submit click failed');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
      // PR-C §3 two-phase submit, extended by #451 (r20): the click is OUT —
      // but a click completing the path is NOT evidence the ATS accepted the
      // POST (r20's ledger said "Submitted ✓" while the live form sat filled
      // and unposted). Before recording `submitted`, the live page must show
      // EVIDENCE — navigation, DOM success markers, or the form's absence with
      // no validation errors. Anything unverifiable is UNKNOWN_SUBMIT.
      try {
        await Promise.resolve(
          page.waitForLoadState?.('domcontentloaded', { timeout: 10_000 })
        ).catch(() => {});
        if (page.isClosed?.()) {
          throw new Error('page died after the submit click');
        }
        const evidence = await Promise.resolve(
          page.evaluate(POST_SUBMIT_EVIDENCE_SCRIPT)
        ).catch(() => null);
        let verdict = submitEvidenceVerdict(preClickUrl, evidence as never);
        // r38 #480 (HIGH): the evidence check runs BEFORE validation condemns.
        // A 'failed' verdict gets ONE delayed re-probe: SPAs render the
        // confirmation asynchronously (r38: a real 201 POST + "All done!" on
        // Recruitee rendered after the first probe, while the stale form's
        // validation chips were still in the DOM — a REAL submission recorded
        // as failed, the inverse of #451). Only a CONFIRMED re-failed verdict —
        // no submission evidence on the re-probe either — fails the row; an
        // uncertain re-probe becomes unknown-submit (verify manually), never a
        // false failed.
        if (verdict.kind === 'failed') {
          await new Promise((r) => setTimeout(r, this.deps.evidenceReprobeDelayMs ?? 2_500));
          const reEvidence = await Promise.resolve(
            page.evaluate(POST_SUBMIT_EVIDENCE_SCRIPT)
          ).catch(() => null);
          const reVerdict = submitEvidenceVerdict(preClickUrl, reEvidence as never);
          if (reVerdict.kind !== 'failed') verdict = reVerdict;
        }
        if (verdict.kind === 'failed') {
          // The form rejected the click client-side (validation errors, still
          // on the form) — nothing was posted; honest FAILED, retryable.
          const networkNote = formatSubmitPosts(submitPosts);
          applyStore.setState(
            jobId,
            'failed',
            (verdict.reason ?? 'the form rejected the submission') +
              (networkNote ? ` — network: ${networkNote}` : '')
          );
          this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
          return;
        }
        if (verdict.kind !== 'submitted') {
          // Unverifiable → UNKNOWN_SUBMIT (needs verification), never submitted.
          throw new Error(`no submission evidence after the click — ${verdict.reason ?? 'acceptance unverifiable'}`);
        }
        applyStore.setState(jobId, 'submitted');
        applyStore.markApplied(jobId);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        this.deps.onActivity?.({ executionId: jobId, type: 'completed', operation: 'submitApplication' });
      } catch (err) {
        // Post-click anomaly → UNKNOWN_SUBMIT. Never FAILED_*, never a retry.
        const networkNote = formatSubmitPosts(submitPosts);
        applyStore.markUnknownSubmit(
          jobId,
          `post-click anomaly — outcome unknown (${String((err as Error).message ?? err).slice(0, 80)})` +
            (networkNote ? ` — network: ${networkNote}` : '')
        );
        this.deps.onStateChange(jobId, 'unknown-submit', applyStore.getByJobId(jobId));
        throw new Error(`submit click issued for ${jobId} but confirmation failed — outcome unknown — verify manually`);
      }
    } finally {
      if (typeof (page as { off?: unknown }).off === 'function') {
        try {
          (page as { off: (e: string, l: never) => unknown }).off('response', onResponse as never);
        } catch {
          // detach is best-effort — the flow's outcome is already recorded
        }
      }
      // The network facts land in the per-job log + the UI feed either way —
      // "no POST captured" is itself the honest absence record (r43's gap).
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_completed',
        operation: 'submitNetwork',
        detail: formatSubmitPosts(submitPosts) || 'no POST request captured in the submit window'
      });
    }
  }

  /**
   * "Don't apply" (issue #32, ux-1): move the row from awaiting-review to the
   * terminal 'cancelled' state. Pure bookkeeping — this never touches the
   * browser, so it deliberately does NOT take the single-flight guard (a
   * submit in flight for a different job must not block a cancel; the state
   * machine itself rejects cancelling a row that already left awaiting-review).
   */
  cancel(jobId: string): void {
    const { applyStore } = this.deps;
    const row = applyStore.getByJobId(jobId);
    // v12 D3: `filling` is now cancellable too — the flag makes the running
    // apply loop stop at its next safe point. awaiting-review cancels
    // immediately, exactly as before.
    if (row && row.state === 'filling') {
      this.cancelRequested.add(jobId);
      applyStore.setState(jobId, 'cancelled');
      this.deps.onStateChange(jobId, 'cancelled', applyStore.getByJobId(jobId));
      return;
    }
    if (!row || row.state !== 'awaiting-review') {
      throw new Error(`job ${jobId} is not awaiting review`);
    }
    applyStore.setState(jobId, 'cancelled');
    this.deps.onStateChange(jobId, 'cancelled', applyStore.getByJobId(jobId));
  }

  /**
   * Chain processing (issue #23, bugs-8): after a job reaches a stop state
   * (awaiting-review, failed, submitted), pull the next queued job and
   * process it. Called from the shell's onStateChange handler; no-ops if
   * nothing is queued or the agent is busy.
   */
  processNextQueued(): void {
    if (this.isBusy()) return;
    // Issue #260: the run was stopped by the user — the auto-advance must not
    // resurrect it (this call also fires from the deferred advance singleFlight
    // schedules after the guard releases, which is exactly how the stopped run
    // used to resume on its own).
    if (this.runStopped) return;
    // Explicit-count plan scope: skip rows outside the planned set (they stay
    // queued; a later unscoped run picks them up). No planned row left in an
    // active state (queued/filling/awaiting-review) = the plan drained: tell
    // the shell to release the scope INSTEAD of falling through to the whole
    // queue (issue #239 — a drain-clear in the shell's onStateChange ran
    // mid-guard, so the deferred auto-advance that fired after the guard
    // released saw a null scope and started unplanned rows).
    const scope = this.deps.queueScope?.() ?? null;
    if (scope) {
      const stillActive = this.deps.applyStore
        .list()
        .some(
          (r) =>
            scope.has(r.job_id) &&
            (r.state === 'queued' || r.state === 'filling' || r.state === 'awaiting-review')
        );
      if (!stillActive) {
        this.deps.onScopeDrained?.();
        return;
      }
    }
    const next = this.deps.applyStore.queued().find((r) => !scope || scope.has(r.job_id));
    if (next) {
      // PR-J §Scheduling: consult the scheduler when wired. Not-ok → row stays
      // queued; retry after the required wait (gap) or an hour (cap).
      // v1.0 licensing: a 'license' refusal is NOT a wait — the row refuses
      // visibly with the license reason and the chain STOPS (the remaining
      // rows stay queued for retry after activation; never a browser launch).
      const scheduler = typeof this.deps.scheduler === 'function' ? this.deps.scheduler() : this.deps.scheduler;
      if (scheduler) {
        const decision = scheduler.canStart(next);
        if (!decision.ok) {
          if (decision.reason === 'license') {
            const refused = this.deps.applyStore.setState(
              next.job_id,
              'failed',
              LICENSE_REQUIRED_MESSAGE
            );
            this.deps.onStateChange(next.job_id, 'failed', refused);
            return;
          }
          const waitMs = decision.waitMs > 0 ? Math.min(decision.waitMs, 60 * 60_000) : 60 * 60_000;
          setTimeout(() => this.processNextQueued(), waitMs);
          return;
        }
        scheduler.recordStart(next, Date.now());
      }
      void this.processJob(next.job_id)
        .catch(() => {})
        .finally(() => scheduler?.recordEnd(next));
      return;
    }
    // (Empty-set scope: the find above returns nothing — the drained plan
    // blocks auto-pickup until the shell re-opens the scope.)
  }
}
