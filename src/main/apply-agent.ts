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
import { chromium, type BrowserContext, type Page, type Frame } from 'playwright-core';
import { spawn, execSync } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {
  FormField,
  ProfileData,
  mapForm,
  greenhouseLabel,
  unansweredRequiredFields,
  formatUnansweredRequired
} from './field-mapping';
import {
  ProfileRegistry,
  DEFAULT_PROFILE_ID,
  ProfileRecord
} from './profile-registry';
import {
  readSession,
  writeSession,
  clearSession,
  isSessionFresh,
  SessionRecord
} from './profile-session';
import { ApplyStore, ReviewPayload, ApplicationRow } from './apply-queue';
import { assertHttpUrl } from '../jobpond/client.js';
import type { ActivityType } from './agent-activity';

/**
 * Apply-er v2 agent: attaches to a real Chrome window (full-size, dedicated
 * profile snapshot) over CDP to open the job's application page, scrape the
 * form, fill what it can, and pause for user review before anything is
 * submitted.
 *
 * Anti-bot honesty: v2 makes no attempt to evade detection (real Chrome, real
 * fingerprint). Noted in README.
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
  /\bkeyboard\s*\.\s*(type|press|insertText|down|up)\s*\(/i,
  /\bpressSequentially\s*\(/i,
  /\bInput\s*\.\s*(dispatchKeyEvent|insertText)\s*\(/i,
  /\bwebContents\s*\.\s*sendInputEvent\s*\(/i,
  /require\s*\(\s*['"](robotjs|nut-js)['"]\s*\)/,
  /from\s+['"](robotjs|nut-js)['"]/,
  /\bSendInput\s*\(/,
  /\bglobalKeyboard\b/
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
    '--no-default-browser-check'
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

/** Enumerate form fields via Playwright locator/eval APIs — same shape as v1.
 * Issue #104: frame-aware — iCIMS renders its apply form inside
 * #icims_content_iframe, so the main-frame probe alone sees an empty page.
 * Each same-origin child frame is probed; the frame with a real form wins. */
export async function scrapeFields(page: Page): Promise<
  { ok: true; fields: FormField[]; submitText: string } | { ok: false; error: string }
> {
  const scrapeOne = async (scope: Page | Frame): Promise<
    { ok: true; fields: FormField[]; submitText: string } | { ok: false; error: string }
  > => {
    try {
      // Issue #109: formless scraping — the collector does NOT require a
      // <form> wrapper (Workday's apply form is bare React inputs). When a
      // form exists its controls are preferred; otherwise document-wide.
      // collectFields is fully self-contained, so its source can be shipped
      // into the page as an expression string (closures over module scope do
      // NOT survive Playwright's serialization).
      const result = await scope.evaluate(
        `(${collectFields.toString()})(document)` as never
      );
      return result as
        | { ok: true; fields: FormField[]; submitText: string }
        | { ok: false; error: string };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  };

  // Main frame first; then any child frames (iCIMS: the form is in a child).
  // A child frame's result wins when the main frame has no usable form.
  const mainResult = await scrapeOne(page);
  if (mainResult.ok && mainResult.fields.length > 0) return mainResult;
  const framesFn = (page as Page & { frames?: () => Frame[] }).frames;
  if (typeof framesFn === 'function') {
    for (const frame of framesFn.call(page)) {
      if (frame === (page as unknown as Frame)) continue; // main already probed
      const r = await scrapeOne(frame as unknown as Page);
      if (r.ok && r.fields.length > 0) return r;
    }
  }
  return mainResult;
}

/**
 * Issue #109: dismiss cookie/consent walls (OneTrust, Workday's own banner)
 * that mask both the Apply control and the form. Clicks an obvious
 * accept/decline button; failure is fine (no wall present). Self-contained
 * for page.evaluate serialization.
 */
export async function dismissConsentWall(page: Page): Promise<boolean> {
  return await page.evaluate(() => {
    const texts = [
      /^(accept|agree|allow)( all)?( cookies)?$/i,
      /^accept all$/i,
      /^accept and close$/i,
      /^decline$/i,
      /^reject( all)?$/i
    ];
    const btn = Array.from(document.querySelectorAll('button, a')).find((b) => {
      const t = (b.textContent ?? '').trim();
      return texts.some((re) => re.test(t));
    });
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  });
}

/**
 * Issue #109: click an Apply candidate with Workday fallbacks — the
 * adventureButton anchor's href navigates to itself, so a plain Playwright
 * click can be a no-op on the SPA router; a data-automation-id locator and
 * a JS click are tried before declaring failure. Frame-aware.
 */
export async function clickApplyCandidate(
  page: Page,
  candidate: { text: string; href: string; selector: string }
): Promise<boolean> {
  const scopes: Array<Page | Frame> = [page, ...page.frames()];
  for (const scope of scopes) {
    // 1. The candidate's own selector.
    if (candidate.selector.startsWith('#') || candidate.selector.startsWith('a[')) {
      try {
        await (scope as Frame).locator(candidate.selector).first().click({ timeout: 5_000 });
        return true;
      } catch { /* next */ }
    }
    // 2. data-automation-id containing apply (Workday adventureButton).
    try {
      const byData = (scope as Frame).locator('[data-automation-id*="pply" i]').first();
      if ((await byData.count()) > 0) {
        await byData.click({ timeout: 5_000 });
        return true;
      }
    } catch { /* next */ }
    // 3. JS-level click on the best text match (SPA-router safe).
    try {
      const did = await (scope as Frame).evaluate((text: string) => {
        const needle = text.trim().toLowerCase();
        const el = Array.from(
          document.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"]')
        ).find((b) => {
          const t = (b.textContent ?? '').trim().toLowerCase();
          if (!needle || !t.includes(needle)) return false;
          const href = (b.getAttribute('href') ?? '').toLowerCase();
          return /apply|applyurl/i.test(t) || /apply|applyurl/i.test(href);
        });
        if (!el) return false;
        (el as HTMLElement).click();
        return true;
      }, candidate.text);
      if (did) return true;
    } catch { /* next */ }
  }
  // 4. SPA-router fallback: an href ending in /apply (or an applyUrl link)
  // IS the destination — navigate to it directly. Live verification
  // (issue #109): Workday's adventureButton click can be a router no-op.
  if (candidate.href && /\/apply\/?$|applyurl/i.test(candidate.href)) {
    try {
      assertHttpUrl(candidate.href);
      await page.goto(candidate.href, {
        waitUntil: 'domcontentloaded',
        timeout: 45_000
      });
      return true;
    } catch { /* fall through */ }
  }
  return false;
}

/**
 * Issue #109: find the best Apply-type control on the page, including inside
 * child frames (iCIMS's Apply lives in #icims_content_iframe). Returns the
 * candidate with a Playwright-usable selector, or null. Frame candidates are
 * reported with their frame's selector scope.
 */
export async function findApplyCandidateOnPage(
  page: Page
): Promise<{ text: string; href: string; selector: string } | null> {
  const probeOne = async (scope: Page | Frame) => {
    try {
      return await scope.evaluate(() => {
        const sel =
          'a, button, input[type="button"], input[type="submit"], [role="button"]';
        const els = Array.from(document.querySelectorAll(sel));
        const hrefRe = /apply|applyurl/i;
        const textRe = /^apply\b|^apply now\b|^apply manually\b|^start your application\b/i;
        let hrefHit: { text: string; href: string; selector: string } | null = null;
        let textHit: { text: string; href: string; selector: string } | null = null;
        let attrHit: { text: string; href: string; selector: string } | null = null;
        for (const el of els) {
          const tag = el.tagName;
          const role = el.getAttribute('role');
          const isRole = role === 'button' || role === 'link';
          const isInput =
            tag === 'INPUT' &&
            ['button', 'submit'].includes((el.getAttribute('type') ?? '').toLowerCase());
          if (!isRole && tag !== 'A' && tag !== 'BUTTON' && !isInput) continue;
          const href = (el.getAttribute('href') ?? '').trim();
          const text = (el.textContent ?? '').trim();
          const attrs = `${el.getAttribute('data-automation-id') ?? ''} ${
            typeof el.className === 'string' ? el.className : ''
          } ${el.id}`;
          const isAttr = /apply/i.test(attrs) && text.length < 60;
          if (!(hrefRe.test(href) || textRe.test(text) || isAttr)) continue;
          const cssEsc = (v: string) => v.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
          const selector = el.id
            ? `#${cssEsc(el.id)}`
            : href
              ? `a[href="${href.replace(/"/g, '\\"')}"]`
              : `text=${text}`;
          const c = { text, href, selector };
          if (href && hrefRe.test(href) && !hrefHit) hrefHit = c;
          else if (textRe.test(text) && !textHit) textHit = c;
          else if (isAttr && !attrHit) attrHit = c;
        }
        return hrefHit ?? textHit ?? attrHit;
      });
    } catch {
      return null;
    }
  };
  const main = await probeOne(page);
  if (main) return main;
  const framesFn = (page as Page & { frames?: () => Frame[] }).frames;
  if (typeof framesFn === 'function') {
    for (const frame of framesFn.call(page)) {
      if (frame === (page as unknown as Frame)) continue;
      const r = await probeOne(frame as unknown as Page);
      if (r) return r;
    }
  }
  return null;
}

/**
 * Fill one field via Playwright APIs. SELECT keeps v1's fallback order:
 * exact text → case-insensitive text → option value. File inputs use
 * setInputFiles — v2 fixes v1's known "file inputs must be attached
 * natively" limitation. Playwright fires input/change events itself.
 * Issue #104: frame-aware — when the main frame lacks the field, child
 * frames (iCIMS's #icims_content_iframe) are tried in order.
 */
export async function fillOne(
  scope: Page,
  id: string,
  value: string
): Promise<{ ok: boolean; reason?: string }> {
  const fillInScope = async (page: Page): Promise<{ ok: boolean; reason?: string }> => {
    const locator = page.locator(`[name="${cssEscape(id)}"], #${cssEscape(id)}`).first();
    if ((await locator.count()) === 0) return { ok: false };
    const tag = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
    if (tag === 'select') {
      const select = page.locator(`select[name="${cssEscape(id)}"], select#${cssEscape(id)}`).first();
      const options = await select.locator('option').allTextContents();
      const values = await select.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
      let chosen: string | null = null;
      for (let i = 0; i < options.length; i++) {
        if (options[i].trim() === value) { chosen = values[i]; break; }
      }
      if (chosen === null) {
        for (let i = 0; i < options.length; i++) {
          if (options[i].trim().toLowerCase() === value.toLowerCase()) { chosen = values[i]; break; }
        }
      }
      if (chosen === null) {
        for (const v of values) {
          if (v === value) { chosen = v; break; }
        }
      }
      if (chosen === null) return { ok: false, reason: 'no matching option' };
      await select.selectOption(chosen);
      return { ok: true };
    }
    if (tag === 'input' && (await locator.getAttribute('type')) === 'file') {
      // File inputs need a real path; Playwright attaches natively.
      return { ok: false, reason: 'file inputs are attached separately via setInputFiles' };
    }
    await locator.fill(value);
    return { ok: true };
  };

  const mainResult = await fillInScope(scope).catch(() => ({ ok: false }));
  if (mainResult.ok) return mainResult;
  // Main frame doesn't hold the field — try child frames (iCIMS).
  const framesFn = (scope as Page & { frames?: () => Frame[] }).frames;
  if (typeof framesFn === 'function') {
    for (const frame of framesFn.call(scope)) {
      try {
        const r = await fillInScope(frame as unknown as Page);
        if (r.ok) return r;
      } catch {
        // frame navigated away / cross-origin — try the next
      }
    }
  }
  return mainResult;
}

/** Attach a resume to the first empty file input on the page (if any). */
async function attachResume(
  page: Page,
  resumePath: string,
  coverLetterPath?: string
): Promise<{ attached: boolean; resumeInputPresent: boolean }> {
  const inputs = page.locator('input[type="file"]');
  const n = await inputs.count();
  let resumeAttached = false;
  let coverAttached = false;
  // True when the form actually has a non-cover-letter file input the resume
  // could have gone to — the caller may only fail with "resume not attached"
  // when the form asked for a resume at all (a cover-letter-only form never
  // does).
  let resumeInputPresent = false;
  for (let i = 0; i < n; i++) {
    const input = inputs.nth(i);
    // Identify the input: label text via the accessible name / id / name
    // attrs (Playwright's locator doesn't give us the label directly).
    const attrs = await input
      .evaluate((el) => ({
        id: el.id ?? '',
        name: el.getAttribute('name') ?? '',
        aria: el.getAttribute('aria-label') ?? '',
        cls: el.className ?? ''
      }))
      .catch(() => ({ id: '', name: '', aria: '', cls: '' }));
    const text = `${attrs.id} ${attrs.name} ${attrs.aria} ${attrs.cls}`;
    const isCover = /cover[\s_-]*ing?[\s_-]*letter|cover[\s_-]*letter/i.test(text);
    if (isCover) {
      if (coverLetterPath) {
        try {
          await input.setInputFiles(coverLetterPath);
          coverAttached = true;
        } catch {
          // hidden/disabled input — try the next one
        }
      }
      continue; // a cover-letter input is never a resume target
    }
    resumeInputPresent = true;
    if (!resumeAttached) {
      try {
        await input.setInputFiles(resumePath);
        resumeAttached = true;
      } catch {
        // hidden/disabled input — try the next one
      }
    }
  }
  return { attached: resumeAttached || coverAttached, resumeInputPresent };
}

/** Click the form's submit button through Playwright. */
async function clickSubmit(page: Page): Promise<{ ok: boolean; error?: string }> {
  const form = page.locator('form');
  if ((await form.count()) === 0) return { ok: false, error: 'no form' };
  // No .first() on the form handle: locator('form') already resolves to the
  // first match, and strict-mode off means the inner locator click targets
  // the first submit button. Some test doubles return null from .first(),
  // or expose a single flat locator with no nested .locator() — in that case
  // the submit button IS the form locator itself.
  const btn =
    typeof form.locator === 'function' ? form.locator('[type=submit], button') : form;
  if ((await btn.count()) === 0) return { ok: false, error: 'no submit button' };
  await btn.click();
  return { ok: true };
}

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
import { resolveLocateModel } from './config';
import { LocateCache } from './locate-cache';
import { FieldMappingCache, fieldCacheKey } from './mapping-cache';
import { fingerprintAts, applyRecipe } from './ats-recipes';
import { resolveField, isCoverLetterField } from './ats-resolver';
import { waitForFormReady, userFacingFormFailure } from './form-readiness';
import { friendlyFailure } from './friendly-failure';
import { FailureBreaker, BREAKER_MESSAGE } from './apply-run';
import { collectFields } from './form-collect';
import { fillWithReadback, type LadderState } from './dom-readback';
import { findApplyCandidate, MAX_APPLY_HOPS } from './apply-hop';
import {
  CAPTCHA_PAUSE_MESSAGE,
  detectCaptchaField,
  detectCaptchaInHtml,
  detectOtpField,
  pollForOtp
} from './apply-otp';
import {
  extractCaptchaWidget,
  injectCaptchaToken,
  solveCaptcha
} from './captcha-solver';
import { redactCaptchaSecrets } from './captcha-secrets';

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
   * Locate-model split (PR #204): settings read for `locateModel`, passed to
   * resolveLocateModel for model-backed calls. Unset → single-model behavior.
   * A function so a Settings change takes effect on the next call.
   */
  locateModelPrefs?: () => { locateModel?: string | null };
  applyStore: ApplyStore;
  getProfile: () => ProfileData | null;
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
  onBlocker?: (jobId: string, blocker: { kind: 'captcha' | 'otp-timeout' | 'run-paused'; message: string }) => void;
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
}

/** Default Chrome user-data dir to snapshot (per-user profile). */
function defaultChromeProfileSourceDir(): string {
  return path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\User Data');
}

/**
 * Issue #153 Phase 2: the registry-facing launch entry point. Shared spawn
 * mechanics with spawnAndConnect (module-level so both the default
 * single-profile path and named profiles use the identical flag/port/wait
 * logic — no drift between the two paths).
 *
 * A named profile in use by another browser window is surfaced as a
 * PROFILE_IN_USE error — NO silent fallback (a silent profile swap mid-apply
 * corrupts the run's expectations: logins may be missing on the new dir).
 * The legacy default path keeps isExistingSessionFailure →
 * cdpLaunchFallbackDir behavior unchanged.
 */
export class ProfileInUseError extends Error {
  constructor(profileName: string) {
    super(
      `profile "${profileName}" is in use — close the other browser window or pick another profile`
    );
    this.name = 'ProfileInUseError';
  }
}

export interface LaunchForProfileResult {
  endpoint: string;
  context: BrowserContext;
  child: { kill: () => void };
  /** True when the session was reattached instead of a cold spawn. */
  reattached: boolean;
}

/** Ask the endpoint's /json/list for live page target ids (reattach probe). */
async function listLiveTargets(endpoint: string): Promise<string[]> {
  try {
    const res = await fetch(`${endpoint.replace(/\/+$/, '')}/json/list`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!res.ok) return [];
    const list = (await res.json()) as Array<{ type?: string; id?: string }>;
    return list.filter((t) => t.type === 'page' && t.id).map((t) => t.id as string);
  } catch {
    return [];
  }
}

export async function launchForProfile(opts: {
  registry: ProfileRegistry;
  profileId: string;
  showBrowser: boolean;
  /** chrome-profile root — session.json lives here. */
  sessionRoot: string;
  findExe?: typeof findBrowserExecutable;
  pickPort?: typeof pickFreePort;
  waitEndpoint?: typeof waitForCdpEndpoint;
  connect?: (endpoint: string) => Promise<BrowserContext>;
  /** Test seam: enumerate live page targets on an endpoint (reattach probe). */
  listTargets?: (endpoint: string) => Promise<string[]>;
  /** Test seam: spawn the browser; returns a killable handle. */
  spawnBrowser?: (
    exe: string,
    args: string[]
  ) => { kill: () => void; on: (ev: string, cb: (err?: Error) => void) => void };
  now?: number;
}): Promise<LaunchForProfileResult> {
  const findExe = opts.findExe ?? findBrowserExecutable;
  const pickPort = opts.pickPort ?? pickFreePort;
  const waitEndpoint = opts.waitEndpoint ?? waitForCdpEndpoint;
  const listTargets = opts.listTargets ?? listLiveTargets;
  const spawnBrowser =
    opts.spawnBrowser ??
    ((exe: string, args: string[]) => {
      const child = spawn(exe, args, { stdio: 'ignore', detached: false });
      return child;
    });
  const connect =
    opts.connect ?? (async (endpoint: string) => {
      const browser = await chromium.connectOverCDP(endpoint);
      return browser.contexts()[0] ?? (await browser.newContext({ viewport: null }));
    });

  const exe = findExe();
  if (!exe) {
    throw new Error(
      'no browser available — install Chrome or Edge so the apply agent can attach to it'
    );
  }

  // ── Phase 3: reattach when the SAME profile has a fresh, live session ──
  const session = readSession(opts.sessionRoot);
  if (
    session &&
    isSessionFresh(session, opts.profileId, opts.now ?? Date.now()) &&
    opts.profileId !== DEFAULT_PROFILE_ID
  ) {
    const endpoint = `http://127.0.0.1:${session.port}`;
    const live = await listTargets(endpoint);
    if (live.length > 0) {
      const context = await connect(endpoint);
      return {
        endpoint,
        context,
        child: { kill: () => {} }, // we did not spawn it — never kill it here
        reattached: true
      };
    }
    // Dead socket → fall through to spawn; drop the stale record first.
    clearSession(opts.sessionRoot);
  }

  // ── Resolve the profile to a user-data-dir ──
  let userDataDir: string;
  let record: ProfileRecord | null = null;
  if (opts.profileId === DEFAULT_PROFILE_ID) {
    userDataDir = opts.registry.profileDir(DEFAULT_PROFILE_ID);
  } else {
    const resolved = opts.registry.resolveProfile(opts.profileId);
    if (!resolved) userDataDir = opts.registry.profileDir(DEFAULT_PROFILE_ID);
    else {
      userDataDir = resolved.userDataDir;
      record = resolved.record;
    }
  }

  const spawnOnce = async (dir: string) => {
    const port = await pickPort();
    const endpoint = `http://127.0.0.1:${port}`;
    const child = spawnBrowser(exe, buildCdpLaunchArgs(port, dir, { showBrowser: opts.showBrowser }));
    const up = await waitEndpoint(endpoint);
    if (!up) {
      try { child.kill(); } catch { /* already dead */ }
      const probeMsg = `the browser debug endpoint did not open at ${endpoint}`;
      throw new Error(probeMsg);
    }
    return { endpoint, child };
  };

  let spawned: { endpoint: string; child: import('node:child_process').ChildProcess };
  try {
    spawned = await spawnOnce(userDataDir);
  } catch (err) {
    const message = String((err as Error).message ?? err);
    if (isExistingSessionFailure(message) && record) {
      // Named profile locked by another window: surface to the UI, never
      // silently swap profiles mid-apply.
      throw new ProfileInUseError(record.name);
    }
    // Default profile keeps the legacy fallback behavior: one retry in a
    // fresh jobly-dedicated dir.
    if (isExistingSessionFailure(message)) {
      spawned = await spawnOnce(cdpLaunchFallbackDir(userDataDir));
    } else {
      throw err;
    }
  }

  const context = await connect(spawned.endpoint);
  return {
    endpoint: spawned.endpoint,
    context,
    child: { kill: () => { try { spawned.child.kill(); } catch { /* dead */ } } },
    reattached: false
  };
}

/** Persist the current CDP session for a later reattach (Phase 3). */
export function persistSessionForProfile(
  sessionRoot: string,
  profileId: string,
  endpoint: string,
  targetIds: string[]
): void {
  const port = Number(endpoint.match(/:(\d+)$/)?.[1] ?? 0);
  if (!port || targetIds.length === 0) return;
  writeSession(sessionRoot, { profileId, port, targetIds, at: new Date().toISOString() });
}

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
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private spawnedBrowser: { kill: () => void } | null = null;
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
   * Launch (or reuse) the CDP-attached browser. B1: spawn the user's real
   * Chrome (Edge fallback) with a minimal flag set and attach over CDP.
   * Reports which browser won so the chat can tell the user.
   */
  private async browser(): Promise<BrowserContext> {
    // v8 QA D2: a cached context can die out from under us (the browser is
    // killed, a crash, or the profile was locked by a stale instance).
    // Detect a closed/dead cached context and relaunch instead.
    // PR-B relaunch gate: only with the DB's permission (no resurrection).
    if (this.context && this.contextClosed()) {
      if (this.currentJobId && !this.relaunchAllowed(this.currentJobId)) {
        throw new Error(`relaunch gate closed for ${this.currentJobId} — not relaunching`);
      }
      console.error('[apply-agent] cached browser context was closed — relaunching');
      this.context = null;
      this.page = null;
    }
    if (this.context) return this.context;
    const profileDir = this.deps.profileDir ?? '';
    if (!profileDir) throw new Error('no chrome-profile directory configured');
    // Issue #153: a named profile (registry wired + id != default) launches
    // through launchForProfile — persistent dir, session reattach, and a
    // ProfileInUseError surfaced to the UI instead of a silent swap.
    const requested = this.deps.joblyProfile?.() ?? DEFAULT_PROFILE_ID;
    if (this.deps.profileRegistry && requested !== DEFAULT_PROFILE_ID) {
      const result = await launchForProfile({
        registry: this.deps.profileRegistry,
        profileId: requested,
        showBrowser: this.deps.showBrowserPref ? this.deps.showBrowserPref() : true,
        sessionRoot: profileDir
      });
      this.context = result.context;
      this.contextProfileId = requested;
      this.spawnedBrowser = result.child;
      // Phase 3: persist the session so a NEXT run for the same profile can
      // reattach instead of spawning cold. Only for cold spawns — a
      // reattached session is already persisted.
      if (!result.reattached) {
        try {
          const list = await fetch(`${result.endpoint}/json/list`, {
            signal: AbortSignal.timeout(1500)
          });
          const targets = list.ok
            ? ((await list.json()) as Array<{ type?: string; id?: string }>)
                .filter((t) => t.type === 'page' && t.id)
                .map((t) => t.id as string)
            : [];
          persistSessionForProfile(profileDir, requested, result.endpoint, targets);
        } catch {
          // session persistence is best-effort; the next run just spawns cold
        }
      }
      return this.context;
    }
    const launcher =
      this.deps.launchContext ??
      (async (dir: string) => this.launchOverCdp(dir));
    this.context = await launcher(profileDir);
    this.contextProfileId = null;
    return this.context;
  }

  /**
   * The B1 CDP-attach launcher: find an installed browser, snapshot the
   * user's Chrome profile into the user-data-dir, spawn it with minimal
   * flags, wait for the debug socket, and connectOverCDP. A profile-snapshot
   * failure falls back to a fresh dir; a Chrome spawn failure retries with
   * Edge.
   */
  private async launchOverCdp(userDataDir: string): Promise<BrowserContext> {
    try {
      return await this.spawnAndConnect(userDataDir, true);
    } catch (err) {
      // B1: profile lock — the user's own Chrome (or a stale instance) is
      // holding the snapshot dir. Retry ONCE with a fresh jobly-dedicated dir
      // instead of failing every launch while Chrome is open.
      const message = String((err as Error).message ?? err);
      if (isExistingSessionFailure(message)) {
        console.error(
          '[apply-agent] user-data-dir appears locked — retrying with a fresh dir:',
          message
        );
        return await this.spawnAndConnect(cdpLaunchFallbackDir(userDataDir), false);
      }
      throw err;
    }
  }

  /**
   * One spawn attempt: snapshot (optional), spawn the browser with minimal
   * flags, wait for the debug socket, connectOverCDP. `snapshot` is false on
   * the B1 retry — a locked dir means the copy itself may be poisoned.
   */
  private async spawnAndConnect(userDataDir: string, snapshot: boolean): Promise<BrowserContext> {
    const exe = findBrowserExecutable();
    if (!exe) {
      throw new Error(
        'no browser available — install Chrome or Edge so the apply agent can attach to it'
      );
    }
    const label = browserLabelFor(exe);
    // Snapshot the user's real profile (logins/preferences ride along). On
    // failure use the configured dir as-is (fresh/agent-owned).
    if (
      snapshot &&
      !copyProfileSnapshot(this.deps.chromeProfileSourceDir ?? defaultChromeProfileSourceDir(), userDataDir)
    ) {
      console.error('[apply-agent] profile snapshot failed — using a fresh user-data-dir');
      fs.mkdirSync(userDataDir, { recursive: true });
    }
    const port = await pickFreePort();
    const endpoint = `http://127.0.0.1:${port}`;
    // Issue #150: read the visibility preference per launch, not at startup.
    const showBrowser = this.deps.showBrowserPref ? this.deps.showBrowserPref() : true;
    const child = spawn(exe, buildCdpLaunchArgs(port, userDataDir, { showBrowser }), {
      stdio: 'ignore',
      detached: false
    });
    this.spawnedBrowser = child;
    child.on('error', (err) => console.error('[apply-agent] browser spawn error:', err.message));
    const up = await waitForCdpEndpoint(endpoint);
    if (!up) {
      try { child.kill(); } catch { /* already dead */ }
      this.spawnedBrowser = null;
      throw new Error(`the ${label} debug endpoint did not open at ${endpoint}`);
    }
    try {
      // connectOverCDP hands back a Browser; the default context (the one
      // backed by --user-data-dir) is its only pre-existing context.
      const browser = await chromium.connectOverCDP(endpoint);
      const context =
        browser.contexts()[0] ?? (await browser.newContext({ viewport: null }));

      return context;
    } catch (err) {
      try { child.kill(); } catch { /* already dead */ }
      this.spawnedBrowser = null;
      throw err;
    }
  }

  /** True when the cached context can no longer produce pages. Playwright
   * exposes no isClosed() on BrowserContext, so probe it: a dead context
   * rejects newPage with "Target page, context or browser has been closed". */
  private contextClosed(): boolean {
    if (!this.context) return false;
    // A closed context has no open pages AND rejects a probe newPage; probing
    // is async, so the cheap synchronous signal is: the cached page is closed
    // AND the context has been through a close()/crash. We treat a rejected
    // newPage (handled in pageForJob) plus an explicit closed flag.
    return this.contextDestroyed;
  }

  private contextDestroyed = false;

  private async pageForJob(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    // PR-B relaunch gate: a dead page triggers the relaunch path below — only
    // with the DB's permission (autopilot on + active run + epoch match).
    if (this.currentJobId && !this.relaunchAllowed(this.currentJobId)) {
      throw new Error(`relaunch gate closed for ${this.currentJobId} (stopped or epoch moved) — not relaunching`);
    }
    const context = await this.browser();
    try {
      this.page = await context.newPage();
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
      this.context = null;
      this.page = null;
      const message = String((err as Error).message ?? err);
      console.error('[apply-agent] browser context died — relaunching:', message);
      const fresh = await this.browser();
      this.contextDestroyed = false;
      this.page = await fresh.newPage();
      return this.page;
    }
  }

  async close(): Promise<void> {
    if (this.page && !this.page.isClosed()) await this.page.close().catch(() => {});
    if (this.context) await this.context.close().catch(() => {});
    this.page = null;
    this.context = null;
    this.contextDestroyed = false;
    this.contextProfileId = null;
    // The spawned browser is ours: shutting the agent down shuts it down too.
    if (this.spawnedBrowser) {
      try { this.spawnedBrowser.kill(); } catch { /* already dead */ }
      this.spawnedBrowser = null;
    }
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
      const openLeg = async (): Promise<Page> => {
        const page = await this.pageForJob();
        const navTimeoutMs = this.deps.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
        await page.goto(row.url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.min(navTimeoutMs, 45_000)
        });
        return page;
      };
      let page: Page;
      const openingDeadlineAt = Date.now() + openingDeadlineMs;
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
      const applyHops = Math.max(0, this.deps.maxApplyHops ?? MAX_APPLY_HOPS);
      for (let hop = 0; hop < applyHops; hop++) {
        // Probe: is there already a form to scrape? If yes, stop hopping.
        const probe = await scrapeFields(page).catch(() => ({ ok: false as const, error: '' }));
        if (probe.ok && probe.fields.length > 0) break;
        // Cookie/consent walls (Workday, ADP) mask the Apply control and the
        // form — dismiss first (live verification, issue #109).
        await dismissConsentWall(page).catch(() => {});
        const candidate = await findApplyCandidateOnPage(page).catch(() => null);
        if (!candidate) break;
        this.deps.onActivity?.({
          executionId: jobId,
          type: 'tool_call',
          operation: 'clickApply',
          detail: `hop ${hop + 1}: clicking "${candidate.text.slice(0, 40)}"`
        });
        try {
          await clickApplyCandidate(page, candidate);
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
        await page.waitForTimeout(3_000);
      }

      // Issue #104: iCIMS (and other JS-rendered ATS pages) mount the form
      // AFTER domcontentloaded — an immediate scrape sees an empty page and
      // fails with "no form found on page". Wait for selector-based form
      // readiness (poll with backoff) before scraping. Progress goes to the
      // modal run feed via onActivity (issue #102), never to chat via onStatus.
      const ready = await waitForFormReady(page, {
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
        probe: async () => {
          const s = await scrapeFields(page);
          return s.ok
            ? { form: true, fields: s.fields.length }
            : { form: false, fields: 0 };
        }
      }).catch(() => ({ ok: false as const, error: 'no form found on page' }));
      if (!ready.ok) {
        const reason = userFacingFormFailure(ready.error);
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

      // ── TIER 0: ATS recipe ──
      // Deterministic, per-ATS field naming. Claims what it can out of the
      // still-unmapped fields before any matching/LLM work — and the claims
      // become REAL fills: each claimed field's profile key is resolved
      // through the value allowlist here. (A bare claim used to only EXCLUDE
      // the field from the tiers below without filling anything, silently
      // leaving e.g. Greenhouse job_application[full_name] empty.)
      const ats = fingerprintAts(row.url);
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
          ariaLabel: null,
          placeholder: null,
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

      let fillOk = false;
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
      const allMapped = [...mapped, ...recipeMapped, ...semanticMapped, ...tier2Mapped];
      const textFills = allMapped.filter((m) => m.value !== null && m.field.type !== 'file');
      if (textFills.length > 0) {

        this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'fillFields' });
        for (const m of textFills) {
          if (checkCancel()) return; // v12 D3: cooperative cancel between steps
          const res = await fillOne(page, m.field.id, m.value as string).catch(() => ({ ok: false }));
          if (res.ok) fillOk = true;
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
      if (captchaDetected && !(await this.tryAutoSolveCaptcha(jobId, page, String(captchaHtml)))) {
        await this.pauseForBlocker(jobId, 'captcha', CAPTCHA_PAUSE_MESSAGE);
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

      if (profile.resumePath) {
        this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'attachResume' });
        const attach = await attachResume(page, profile.resumePath, profile.coverLetterPath).catch(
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

      const screenshot = await page
        .screenshot({ type: 'png' })
        .then((buf) => `data:image/png;base64,${buf.toString('base64')}`)
        .catch(() => null);
      // Issue #187: aggregate the required questions nothing could answer —
      // every tier's fills count as answered; the misses are the review's
      // "unanswered required" list.
      const answeredIds = new Set(allMapped.map((m) => m.field.id));
      const unansweredRequired = unansweredRequiredFields(scrape.fields, answeredIds);
      const payload: ReviewPayload = {
        jobId,
        fields: mapped.map((m) => ({
          key: m.field.id,
          label: greenhouseLabel(m.field),
          value: m.value ?? ''
        })),
        unmapped: finalUnmapped.map((f) => ({
          id: f.id,
          label: greenhouseLabel(f) || f.id
        })),
        screenshot,
        unansweredRequired,
        // Issue #157: memory-derived company context, shown in the review
        // panel so the user sees what the agent knows before submitting.
        companyContext: companyContext || null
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
   * user's own 2Captcha account. Returns true when a token was obtained AND
   * injected — the run continues without the blocker modal. Any failure
   * (no key, submit error, poll timeout, injection failure) returns false and
   * the caller falls back to the human-in-the-loop pause; the failure reason
   * is scrubbed of the API key before it reaches any activity surface.
   */
  private async tryAutoSolveCaptcha(jobId: string, page: Page, html: string): Promise<boolean> {
    const apiKey = this.deps.captchaApiKey?.() ?? null;
    if (!apiKey) return false;
    const htmlWidget = extractCaptchaWidget(html);
    // Field-detected captcha without extractable widget markup: try the common
    // h-captcha textarea case with the page url only (2Captcha needs a sitekey;
    // without one we cannot submit → fallback).
    const widget =
      htmlWidget ??
      (html ? null : await page.evaluate(() => document.documentElement.outerHTML).then((h) => extractCaptchaWidget(String(h))).catch(() => null));
    if (!widget) return false;
    const pageUrl = page.url();
    this.deps.onActivity?.({
      executionId: jobId,
      type: 'tool_call',
      operation: 'captchaSolve',
      detail: '2Captcha auto-solve started'
    });
    try {
      const token = await solveCaptcha({
        apiKey,
        kind: widget.kind,
        sitekey: widget.sitekey,
        pageUrl,
        pollIntervalMs: this.deps.captchaSolverOptions?.pollIntervalMs,
        deadlineMs: this.deps.captchaSolverOptions?.deadlineMs ?? 120_000
      });
      const injected = await injectCaptchaToken(page, widget.kind, token);
      if (!injected) return false;
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_completed',
        operation: 'captchaSolve',
        detail: 'CAPTCHA solved automatically via 2Captcha'
      });
      return true;
    } catch (err) {
      // Hard rule: the API key never reaches any surface — scrub the error.
      const reason = redactCaptchaSecrets(String((err as Error).message ?? err));
      this.deps.onActivity?.({
        executionId: jobId,
        type: 'tool_failed',
        operation: 'captchaSolve',
        detail: `2Captcha auto-solve failed — falling back to manual solve (${reason})`
      });
      return false;
    }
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

  private async doSubmit(jobId: string, answers: Record<string, string>): Promise<void> {
    const { applyStore } = this.deps;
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
    if (!this.page || this.page.isClosed()) {
      applyStore.setState(jobId, 'failed', 'agent page closed — retry to reload the form');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      throw new Error(`agent page is no longer open for ${jobId} — refusing to submit`);
    }
    const page = this.page;
    // PR-F: screenshot cap is per-run — one LadderState shared by every
    // fillWithReadback call in this submit pass.
    const ladderState: LadderState = { screenshots: [] };
    // Submit-after-navigation guard (issue #23, security-4): the review
    // snapshot was taken on the job's URL. If the page has since navigated
    // (user intervention, redirect, reuse for the next job), do not click —
    // whatever is on screen is not the form the user reviewed.
    if (!agentWindowMatchesJob(page.url(), row.url)) {
      applyStore.setState(jobId, 'failed', 'agent window navigated away — retry to reload the form');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      throw new Error(`agent window is no longer on ${row.url} — refusing to submit`);
    }
    // Issue #32 (features-6): the user may have typed answers for questions
    // the agent couldn't map. Fill them into the live form before clicking
    // submit — "Remember" alone must never imply "will be applied this time",
    // and a required question left blank would submit anyway.
    const reviewAnswers = Object.entries(answers)
      .filter(([id, value]) => typeof value === 'string' && value.trim() !== '')
      .map(([id, value]) => ({ id, value: value.trim() }));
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
          const detail = ids
            .map((fid) => retryResults.find((r) => r.id === fid)?.reason ?? '')
            .filter(Boolean)
            .join('; ');
          applyStore.setState(
            jobId,
            'failed',
            `needs-human: could not fill field(s) ${ids.join(', ')} after retry${detail ? ` (${detail})` : ''}`
          );
          this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
          throw new Error(`needs-human: fields ${ids.join(', ')} still failed after one retry`);
        }
      }
    }
    this.deps.onActivity?.({ executionId: jobId, type: 'tool_call', operation: 'submitApplication' });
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
    // PR-C §3 two-phase submit: the click is OUT. From here no honest
    // failure exists — a death/error before confirmation is UNKNOWN_SUBMIT
    // (the application may exist; a guessed failure would retry and
    // duplicate it). A live page that settled normally is the existing
    // submitted contract; anything anomalous in this window lands here.
    try {
      await Promise.resolve(
        (page as Page).waitForLoadState?.('domcontentloaded', { timeout: 10_000 })
      ).catch(() => {});
      const marker = await Promise.resolve(
        (page as Page).evaluate?.(() => window.location.href)
      ).catch(() => null);
      if (page.isClosed?.() || marker === null || marker === undefined) {
        throw new Error('page died after the submit click');
      }
      applyStore.setState(jobId, 'submitted');
      applyStore.markApplied(jobId);
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      this.deps.onActivity?.({ executionId: jobId, type: 'completed', operation: 'submitApplication' });
    } catch (err) {
      // Post-click anomaly → UNKNOWN_SUBMIT. Never FAILED_*, never a retry.
      applyStore.markUnknownSubmit(jobId, `post-click anomaly — outcome unknown (${String((err as Error).message ?? err).slice(0, 80)})`);
      this.deps.onStateChange(jobId, 'unknown-submit', applyStore.getByJobId(jobId));
      throw new Error(`submit click issued for ${jobId} but confirmation failed — outcome unknown — verify manually`);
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
    if (next) void this.processJob(next.job_id).catch(() => {});
    // (Empty-set scope: the find above returns nothing — the drained plan
    // blocks auto-pickup until the shell re-opens the scope.)
  }
}
