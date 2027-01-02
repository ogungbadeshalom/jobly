// C-Hybrid Phase 1 (docs/design-proposals.md, builder-check Q1 resolution):
// the browser-automation surface the apply agent actually uses, extracted
// behind an interface. The CDP-attach TS driver (src/main/drivers/cdp-driver.ts)
// is the PRIMARY implementation; browser-use slots in here as an OPTIONAL
// Phase-2 driver (restricted mode, NO LLM loop — the closed vocabulary is
// immutable, see docs/control-plane-safety-design.md).
//
// Split:
//  - Driver: the attach level — produce pages, tear everything down.
//  - DriverPage / DriverLocator: one automation page, structurally (any
//    Playwright Page/Locator satisfies them, and so do the test doubles).
//  - The page operations (scrapeFields/collectFields, fillOne with the
//    frame-aware probe, clickSubmit, attachResume, consent-wall dismissal,
//    apply-hop candidates) are pure functions over DriverPage defined HERE —
//    every driver gets them for free, which is exactly what keeps a future
//    browser-use driver closed-vocabulary-safe.

/** In-page element handle surface (Playwright Locator satisfies it). */
export interface DriverLocator {
  count(): Promise<number>;
  first(): DriverLocator;
  locator(selector: string): DriverLocator;
  nth(index: number): DriverLocator;
  click(opts?: { timeout?: number }): Promise<unknown>;
  fill(value: string): Promise<unknown>;
  press(key: string): Promise<unknown>;
  /** Per-character typing (owner directive, r17: human-class input). */
  pressSequentially(value: string, opts?: { delay?: number }): Promise<unknown>;
  type?(value: string): Promise<unknown>;
  selectOption(value: string): Promise<unknown>;
  setInputFiles(files: string | string[]): Promise<unknown>;
  getAttribute(name: string): Promise<string | null>;
  allTextContents(): Promise<string[]>;
  evaluate<R = unknown>(fn: unknown, arg?: unknown): Promise<R>;
  evaluateAll<R = unknown>(fn: unknown, arg?: unknown): Promise<R>;
}

/** One automation page. */
export interface DriverPage {
  /**
   * Navigate. The AGENT asserts the URL is http(s) (assertHttpUrl) BEFORE
   * calling this — never load file:/data: into the browser holding the
   * user's saved logins (issue #25 security boundary, defense in depth).
   */
  goto(
    url: string,
    opts?: { waitUntil?: string; timeout?: number }
  ): Promise<unknown>;
  /** Current URL (submit-after-navigation guard). */
  url(): string;
  /** True when the page can no longer be driven. */
  isClosed(): boolean;
  close(): Promise<unknown>;
  /** In-page evaluation (scrape, CAPTCHA HTML read, submit marker). */
  evaluate<R = unknown>(fn: unknown, arg?: unknown): Promise<R>;
  /** Child frames (frame-aware scraping/filling — iCIMS). Optional: doubles
   * without frames are probed main-frame only. */
  frames?(): DriverPage[];
  waitForLoadState(state: string, opts?: { timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<unknown>;
  locator(selector: string): DriverLocator;
  /** PNG screenshot (capped by the caller's readback-ladder state). */
  screenshot(opts?: { type?: 'png' | 'jpeg' }): Promise<Buffer>;
}

/** The attach level: produce pages, then tear everything down. */
export interface Driver {
  /** Open a fresh page in the attached browser. */
  newPage(): Promise<DriverPage>;
  /** Close the page(s) AND the browser this driver spawned (a reattached
   * session's owner browser is the implementation's concern — the CDP
   * driver never kills a browser it did not spawn). */
  close(): Promise<void>;
  /** Issue #366: OS pid of the browser this driver spawned, when it knows
   * one (undefined for a reattached session — not ours to tree-kill). The
   * shell's stop path feeds it to the taskkill /T fallback. */
  spawnedPid?(): number | undefined;
  /** Issue #551: all open pages in the attached browser, oldest first.
   * Optional — the apply agent uses it to ADOPT the destination popup an
   * Apply click opened (arbeitnow: the Apply link opens the ATS in a new
   * tab and the listing page never advances). Drivers without it simply
   * never adopt popups; test doubles stay valid. */
  pages?(): Promise<DriverPage[]>;
}

// ─── Driver registry (Phase 2) ──────────────────────────────────────────────
//
// A closed set of driver ids behind the Driver interface. Owner directive
// (r17 round): `browser-use` is the MAIN driver (the default selection);
// `cdp` (the CDP-attach TS driver) is the automatic fallback whenever the
// browser-use capability probe fails (missing sidecar etc.) — see
// src/main/drivers/browser-use-driver.ts. Selection: JOBBY_APPLY_DRIVER
// env var (jobly.env works the same way), default `browser-use`. An unknown
// id logs a warning and falls back to `cdp`.

import { createCdpDriver } from './drivers/cdp-driver';
import { createBrowserUseDriver } from './drivers/browser-use-driver';

/** The closed vocabulary of drivers. Adding an entry is a design decision. */
export const DRIVER_IDS = ['cdp', 'browser-use'] as const;

type DriverFactory = () => Promise<Driver> | Driver;

const registry: Record<string, DriverFactory> = {
  cdp: () => createCdpDriver(),
  'browser-use': () => createBrowserUseDriver()
};

/** Register or replace a driver factory (tests / future drivers). */
export function registerDriver(id: string, factory: DriverFactory): void {
  registry[id] = factory;
}

/** Drivers that need a capability probe before use (the OPTIONAL ones). */
const PROBED_DRIVER_IDS = ['browser-use'] as const;

/** Resolve the requested driver id: env var, default `browser-use` (owner
 * directive, r17), unknown → cdp. A registry-registered id (test seam /
 * future driver) resolves as itself. */
export function resolveDriverId(env: NodeJS.ProcessEnv = process.env): string {
  const requested = env.JOBBY_APPLY_DRIVER?.trim();
  if (!requested) return 'browser-use';
  if ((DRIVER_IDS as readonly string[]).includes(requested)) return requested;
  if (requested in registry) return requested;
  console.warn(
    `[driver] unknown JOBBY_APPLY_DRIVER '${requested}' — falling back to 'cdp' (valid: ${DRIVER_IDS.join(', ')})`
  );
  return 'cdp';
}

export interface DriverProbeResult {
  available: boolean;
  reason?: string;
}

export interface CreateDriverOptions {
  env?: NodeJS.ProcessEnv;
  /** Test seam: replace the capability probe. */
  probe?: (id: string) => Promise<DriverProbeResult>;
  /** Test seam: inject the registry (defaults to the module registry). */
  registry?: Record<string, DriverFactory>;
}

/**
 * Resolve + probe + construct the driver for this run. Only the OPTIONAL
 * drivers (browser-use) are probed — the PRIMARY cdp driver is always
 * considered available, and a registry-registered id (test seam) is not
 * probed. A failed/unavailable probe falls back to cdp with a
 * logged warning (never throws for availability — a missing optional driver
 * must not kill the apply run).
 */
export async function createDriver(
  opts: CreateDriverOptions = {}
): Promise<{ driver: Driver; id: string; fallbackFrom?: string }> {
  const env = opts.env ?? process.env;
  const reg = opts.registry ?? registry;
  let id = resolveDriverId(env);
  let fallbackFrom: string | undefined;
  if ((PROBED_DRIVER_IDS as readonly string[]).includes(id)) {
    const probe = opts.probe ?? probeDriver;
    const result = await probe(id).catch((err: unknown) => ({
      available: false,
      reason: String((err as Error).message ?? err)
    }));
    console.log(`[driver] capability probe for '${id}': ${result.available ? 'available' : `unavailable (${result.reason ?? 'no reason given'})`}`);
    if (!result.available) {
      console.warn(`[driver] '${id}' unavailable — falling back to primary 'cdp'`);
      fallbackFrom = id;
      id = 'cdp';
    }
  }
  const factory = reg[id];
  if (!factory) throw new Error(`[driver] no factory registered for '${id}'`);
  return { driver: await factory(), id, fallbackFrom };
}


/**
 * Capability probe for an optional driver: is browser-use usable AT ALL —
 * installed, restricted (no-LLM) mode possible, connect_over_cdp attach
 * possible? Phase 2 ships the TS-side seam only (no Python sidecar yet), so
 * this detects the browser-use package/CLI and reports exactly what is
 * missing. When the probe starts passing, the driver flips usable without
 * further seam changes.
 */
export async function probeDriver(id: string): Promise<DriverProbeResult> {
  if (id === 'cdp') return { available: true };
  // browser-use: probe the bundled PyInstaller sidecar (dist/browser-use-sidecar/,
  // owner decision approved 2026-12-21): binary exists + answers a health
  // ping. Until the bundle is present this reports unavailable with the
  // exact gap, and selection falls back to cdp.
  const { probeBrowserUseDriver } = await import('./drivers/browser-use-driver');
  return probeBrowserUseDriver();
}

// ─── Page operations (driver-agnostic, moved verbatim from apply-agent) ─────

import { FormField } from './field-mapping';
import { collectFields } from './form-collect';
import { findConsentDismissButton } from './apply-hop';
import { fieldSelector } from './field-selector';
import { driveManagedWidget, driveRadioChoice, driveCheckboxChoice, MANAGED_WIDGET_SYNC_SCRIPT, HIDDEN_FIELD_CHECK_SCRIPT } from './managed-widget';
// Issue #513: the text fill VERIFIES via the shared read-back + verdict and
// escalates through the SAME commit primitive the ladder uses.
import { READBACK_SCRIPT, NATIVE_SET_SCRIPT, verdict, type ReadbackPayload } from './dom-readback';
import { assertHttpUrl } from '../jobpond/client.js';
import {
  RealismDeps,
  jitterMs,
  fillWorkdayCombobox,
  TYPE_JITTER_MIN_MS,
  TYPE_JITTER_MAX_MS
} from './input-realism';

type DP = DriverPage;

/** Enumerate form fields via locator/eval APIs — same shape as v1.
 * Issue #104: frame-aware — iCIMS renders its apply form inside
 * #icims_content_iframe, so the main-frame probe alone sees an empty page.
 * Each same-origin child frame is probed; the frame with a real form wins. */
export async function scrapeFields(page: DP): Promise<
  { ok: true; fields: FormField[]; submitText: string } | { ok: false; error: string }
> {
  const scrapeOne = async (scope: DP): Promise<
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
  if (typeof page.frames === 'function') {
    for (const frame of page.frames()) {
      if (frame === page) continue; // main already probed
      const r = await scrapeOne(frame);
      if (r.ok && r.fields.length > 0) return r;
    }
  }
  return mainResult;
}

/**
 * Issue #109: dismiss cookie/consent walls (OneTrust, Workday's own banner,
 * Workable/BambooHR overlays) that mask both the Apply control and the form.
 * Uses the broadened pure picker (apply-hop.findConsentDismissButton) so cookie
 * variants like "Got it", "OK", "I accept", "Accept cookies" and the OneTrust
 * close handler are all handled. Failure is fine (no wall present).
 * Self-contained for page.evaluate serialization.
 */
export async function dismissConsentWall(page: DP): Promise<boolean> {
  // findConsentDismissButton is fully self-contained, so its source can be
  // shipped into the page as an expression (same as collectFields).
  return await page.evaluate(
    `(${findConsentDismissButton.toString()})(document)` as never,
    undefined
  ).then((hit) => {
    if (!hit) return false;
    (hit as HTMLElement).click();
    return true;
  });
}

/**
 * Issue #109: click an Apply candidate with Workday fallbacks — the
 * adventureButton anchor's href navigates to itself, so a plain click can be
 * a no-op on the SPA router; a data-automation-id locator and a JS click are
 * tried before declaring failure. Frame-aware.
 */
export async function clickApplyCandidate(
  page: DP,
  candidate: { text: string; href: string; selector: string }
): Promise<boolean> {
  const scopes: DP[] = [page, ...(typeof page.frames === 'function' ? page.frames() : [])];
  for (const scope of scopes) {
    // 1. The candidate's own selector.
    if (candidate.selector.startsWith('#') || candidate.selector.startsWith('a[')) {
      try {
        await scope.locator(candidate.selector).first().click({ timeout: 5_000 });
        return true;
      } catch { /* next */ }
    }
    // 2. data-automation-id containing apply (Workday adventureButton).
    try {
      const byData = scope.locator('[data-automation-id*="pply" i]').first();
      if ((await byData.count()) > 0) {
        await byData.click({ timeout: 5_000 });
        return true;
      }
    } catch { /* next */ }
    // 3. JS-level click on the best text match (SPA-router safe).
    try {
      const did = await scope.evaluate((text: string) => {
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
 * Issue #512B — click a Workday guest/continue control on the
 * sign-in-or-continue interstitial. Mirrors clickApplyCandidate's fallbacks;
 * never navigates to a href (the continue control is an in-sheet action).
 */
export async function clickContinueCandidate(
  page: DP,
  candidate: { text: string; href: string; selector: string }
): Promise<boolean> {
  const scopes: DP[] = [page, ...(typeof page.frames === 'function' ? page.frames() : [])];
  for (const scope of scopes) {
    try {
      await scope.locator(candidate.selector).first().click({ timeout: 5_000 });
      return true;
    } catch { /* next */ }
    try {
      const did = await scope.evaluate((text: string, sel: string) => {
        let el = sel.startsWith('#') || sel.startsWith('a[') || sel.startsWith('[') || sel.startsWith('text=')
          ? document.querySelector(sel)
          : null;
        if (!el) {
          const needle = text.trim().toLowerCase();
          el = Array.from(document.querySelectorAll('a, button, [role="button"]')).find(
            (b) => (b.textContent ?? '').trim().toLowerCase() === needle
          );
        }
        if (!el) return false;
        (el as HTMLElement).click();
        return true;
      }, candidate.text, candidate.selector);
      if (did) return true;
    } catch { /* next */ }
  }
  return false;
}

/**
 * Issue #109: find the best Apply-type control on the page, including inside
 * child frames (iCIMS's Apply lives in #icims_content_iframe). Returns the
 * candidate with a locator-usable selector, or null.
 */
export async function findApplyCandidateOnPage(
  page: DP
): Promise<{ text: string; href: string; selector: string } | null> {
  const probeOne = async (scope: DP) => {
    try {
      const hit = await scope.evaluate(() => {
        const sel =
          'a, button, input[type="button"], input[type="submit"], [role="button"]';
        const els = Array.from(document.querySelectorAll(sel));
        const hrefRe = /(?:^|[\/?&=.#-])apply(?=[\/?&=#]|$)|applyurl/i;
        const textRe = /^apply\b|^apply now\b|^apply manually\b|^start your application\b/i;
        const ariaRe = /^apply\b/i;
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
          const aria = (el.getAttribute('aria-label') ?? '').trim();
          const attrs = `${el.getAttribute('data-automation-id') ?? ''} ${
            typeof el.className === 'string' ? el.className : ''
          } ${el.id}`;
          // r26: control-identity markers only (data-automation-id, or an
          // apply token in the id/class) — the old loose contains-apply rule
          // false-matched unrelated controls (Workato).
          const isAttr =
            (/apply/i.test(el.getAttribute('data-automation-id') ?? '') ||
              /\bapply\b|apply[-_]?btn|btn[-_]?apply/i.test(`${el.id} ${
                typeof el.className === 'string' ? el.className : ''
              }`)) &&
            text.length < 60;
          if (!(hrefRe.test(href) || textRe.test(text) || isAttr || ariaRe.test(aria))) continue;
          const cssEsc = (v: string) => v.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
          const selector = el.id
            ? `#${cssEsc(el.id)}`
            : href
              ? `a[href="${href.replace(/"/g, '\\"')}"]`
              : `text="${text}"`;
          const c = { text, href, selector };
          if (href && hrefRe.test(href) && !hrefHit) hrefHit = c;
          else if (
            (textRe.test(text) || ariaRe.test(aria) || isAttr) &&
            !textHit
          )
            textHit = c;
          else if (isAttr && !attrHit) attrHit = c;
        }
        return hrefHit ?? textHit ?? attrHit;
      });
      // Issue #431: only a well-formed candidate object counts — a double that
      // answers with something else (e.g. an HTML string) is "no candidate",
      // never a clickable control.
      return hit &&
        typeof hit === 'object' &&
        typeof (hit as { selector?: unknown }).selector === 'string'
        ? (hit as { text: string; href: string; selector: string })
        : null;
    } catch {
      return null;
    }
  };
  const main = await probeOne(page);
  if (main) return main;
  if (typeof page.frames === 'function') {
    for (const frame of page.frames()) {
      if (frame === page) continue;
      const r = await probeOne(frame);
      if (r) return r;
    }
  }
  // Canary-1 (#463): a Greenhouse job-boards ROOT page has no Apply control —
  // only job links. Surface the first job link (/jobs/<numeric id>) as the
  // candidate: the hop navigates to the job, whose own page carries the real
  // Apply control.
  const jobLink = await page
    .evaluate(() => {
      const a = Array.from(document.querySelectorAll('a[href*="/jobs/"]')).find((x) =>
        /\/jobs\/\d/i.test(x.getAttribute('href') ?? '')
      );
      return a ? { href: a.getAttribute('href') ?? '', text: (a.textContent ?? '').trim() } : null;
    })
    .catch(() => null);
  if (jobLink && jobLink.href) {
    return {
      text: jobLink.text || jobLink.href,
      href: jobLink.href,
      selector: `a[href="${jobLink.href.replace(/"/g, '\\"')}"]`
    };
  }
  return null;
}

/**
 * Issue #512B — find the Workday guest/continue control on the
 * sign-in-or-continue interstitial (main frame + child frames). Same shape as
 * findApplyCandidateOnPage; returns null when no guest/continue affordance
 * exists (the sheet only offers Sign in).
 */
export async function findContinueCandidateOnPage(
  page: DP
): Promise<{ text: string; href: string; selector: string } | null> {
  const probeOne = async (scope: DP) => {
    try {
      const hit = await scope.evaluate(() => {
        const els = Array.from(
          document.querySelectorAll('a, button, [role="button"], input[type="button"], input[type="submit"]')
        );
        const continueRe =
          /continue without an account|continue as guest|apply without|start your application|apply manually|^continue\b|^continue as guest\b|^apply now\b/i;
        const signInRe = /sign\s*in|log\s*in|login/i;
        for (const el of els) {
          const text = (el.textContent ?? '').trim();
          const aria = (el.getAttribute('aria-label') ?? '').trim();
          const dataAuto = el.getAttribute('data-automation-id') ?? '';
          const cls = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`;
          const label = `${text} ${aria}`;
          if (signInRe.test(label)) continue;
          const isContinue =
            continueRe.test(label) || /^(guest|continue)$/i.test(cls) || /\bcontinue\b|\bguest\b/i.test(dataAuto);
          if (!isContinue) continue;
          const href = (el.getAttribute('href') ?? '').trim();
          const cssEsc = (v: string) => v.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
          const selector = el.id
            ? `#${cssEsc(el.id)}`
            : href
              ? `a[href="${href.replace(/"/g, '\\"')}"]`
              : dataAuto
                ? `[data-automation-id="${dataAuto}"]`
                : `text="${text}"`;
          return { text: text || aria, href, selector };
        }
        return null;
      });
      return hit &&
        typeof hit === 'object' &&
        typeof (hit as { selector?: unknown }).selector === 'string'
        ? (hit as { text: string; href: string; selector: string })
        : null;
    } catch {
      return null;
    }
  };
  const main = await probeOne(page);
  if (main) return main;
  if (typeof page.frames === 'function') {
    for (const frame of page.frames()) {
      if (frame === page) continue;
      const r = await probeOne(frame);
      if (r) return r;
    }
  }
  return null;
}

/** CSS ident/string escape usable in Node (CSS.escape is a browser-only global). */
function cssEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
}

/**
 * Fill one field via locator APIs. SELECT keeps v1's fallback order:
 * exact text → case-insensitive text → option value. File inputs use
 * setInputFiles — v2 fixes v1's known "file inputs must be attached
 * natively" limitation. Fires input/change events like the platform does.
 * Issue #104: frame-aware — when the main frame lacks the field, child
 * frames (iCIMS's #icims_content_iframe) are tried in order.
 */
export async function fillOne(
  scope: DP,
  id: string,
  value: string,
  realism?: RealismDeps
): Promise<{ ok: boolean; reason?: string }> {
  const fillInScope = async (page: DP): Promise<{ ok: boolean; reason?: string }> => {
    // Issue #434: the shared attribute-form selector (field-selector.ts) —
    // the old `#<id>` half was invalid CSS for digit-leading ids (Ashby's
    // UUID question handles) and threw the whole locator.
    const locator = page.locator(fieldSelector(id)).first();
    if ((await locator.count()) === 0) return { ok: false };
    // r29 (#463): a field hidden by a display:none ANCESTOR (Recruitee's
    // form — every field 0×0, offsetParent null) makes locator.fill WAIT for
    // actionability → THROWS, killing the whole fill. The native setter +
    // events COMMITS on those fields (the r28 live commit test). Pre-check
    // the geometry and route hidden fields to the native-setter commit.
    const geometry = (await page
      .evaluate(
        HIDDEN_FIELD_CHECK_SCRIPT,
        { kind: 'hiddenCheck', sel: fieldSelector(id) }
      )
      .catch(() => null)) as { present?: boolean; hidden?: boolean } | null;
    if (geometry?.hidden) {
      const committed = await page
        .evaluate(MANAGED_WIDGET_SYNC_SCRIPT, {
          kind: 'managedSync',
          sel: fieldSelector(id),
          value
        })
        .catch(() => false);
      if (committed) return { ok: true };
      // The commit refused — fall through to the honest locator failure.
    }
    // r18 (#434 gap 3) + r24: a hidden companion (Ashby's managed location
    // widget) can't be filled directly — drive the visible widget instead.
    // Tri-state: 'failed' reports honestly (the ladder must not mask a
    // non-sticking type-ahead); 'not-marked' falls through.
    const drive = await driveManagedWidget(page, id, value);
    if (drive === 'ok') return { ok: true };
    if (drive === 'failed') {
      return { ok: false, reason: 'the managed widget value did not stick' };
    }
    // PR-G: Workday comboboxes take the click→type→listbox→Enter recipe —
    // never a selectOption-style fill. Non-combobox fields fall through.
    if (realism) {
      const combo = await fillWorkdayCombobox(page as never, id, value, realism).catch(
        () => false
      );
      if (combo) return { ok: true };
    }
    const tag = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
    if (tag === 'select') {
      const select = page
        .locator(`select[name="${cssEscape(id)}"], select[id="${cssEscape(id)}"]`)
        .first();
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
      // File inputs need a real path; attached natively via setInputFiles.
      return { ok: false, reason: 'file inputs are attached separately via setInputFiles' };
    }
    if (tag === 'input' && (await locator.getAttribute('type')) === 'radio') {
      // Owner directive (r18 round): choice questions are answered by CLICKING
      // the matching selectable — radios render one per option with the
      // option text in the wrapping label and value="on" everywhere, so the
      // answer matches by LABEL text. Never type into a radio.
      // r18 #434 gap 4 + r19: the shared drive verifies via `checked` and
      // retries with backoff (the label-match route also serves the submit
      // re-drive's answer-fill through the same function).
      const route = await driveRadioChoice(
        page,
        id,
        value,
        realism ? (ms: number) => realism.delay(ms) : undefined
      );
      if (route === 'ok') return { ok: true };
      if (route === 'no-match') {
        return { ok: false, reason: 'no matching option for choice answer' };
      }
      return { ok: false, reason: 'choice click did not register after retries' };
    }
    if (tag === 'input' && (await locator.getAttribute('type')) === 'checkbox') {
      // Canary r7 (#463 defect C): the Radix checkboxes render as 0×0 hidden
      // inputs whose styled LABEL carries the interaction — the typing path's
      // fill/pressSequentially throw on the hidden input (actionability) and
      // the direct clicks never land, so checkValidity() stayed false and the
      // ladder honestly refused. The CHECKBOX drive mirrors the radio
      // label-match route: click the label (the Radix wiring), verify via
      // `checked`, retry with backoff. The answer is the check intent for a
      // single consent box; a group matches by option label.
      const route = await driveCheckboxChoice(
        page,
        id,
        value,
        realism ? (ms: number) => realism.delay(ms) : undefined
      );
      if (route === 'ok') return { ok: true };
      if (route === 'no-match') {
        return { ok: false, reason: 'no matching checkbox for the answer' };
      }
      return { ok: false, reason: 'checkbox click did not register after retries' };
    }
    // Owner directive (r17 round): TYPE every value into human-entered
    // fields — clear first, then per-character pressSequentially. No instant
    // value-set (locator.fill with content) and no paste-class insertText:
    // every character goes through real key events the way a human types.
    // Jitter uses the realism rng when wired, else a fixed 25ms cadence.
    // SELECT and file inputs are handled above.
    //
    // Issue #513 (the Greenhouse defect): the mechanical fill NO LONGER
    // reports ok blindly. React-controlled inputs silently reject fill +
    // pressSequentially — the review card claimed values the DOM never held.
    // Every typing attempt is VERIFIED by the shared DOM read-back (the same
    // verdict the ladder uses), and a non-landing value escalates: native
    // setter + input/change/blur (the React commit) → click → select-all →
    // per-character type → page-scoped insertText. ok ONLY on a verified
    // landing; the honest {ok:false, reason} otherwise (the caller reports
    // the miss — never a silent claim). A read-back that does not answer in
    // our payload shape (unavailable) leaves the mechanical result standing —
    // there is no DOM truth to verify against, and failing every fill on a
    // blocked evaluate would over-refuse honest fills.
    const delay = realism
      ? jitterMs(realism.rng, TYPE_JITTER_MIN_MS, TYPE_JITTER_MAX_MS)
      : 25;
    await locator.fill('');
    await (locator as {
      pressSequentially(v: string, o: { delay: number }): Promise<unknown>;
    }).pressSequentially(value, { delay });
    const readBack = async (): Promise<ReadbackPayload | null> => {
      try {
        const rb = (await page.evaluate(READBACK_SCRIPT, {
          kind: 'readback',
          sel: fieldSelector(id)
        })) as ReadbackPayload | null;
        return rb ?? null;
      } catch {
        return null; // read-back unavailable — no DOM truth to verify against
      }
    };
    let rb = await readBack();
    // An alien payload (no `found` boolean) is not a DOM read-back — the
    // mechanical result stands (test doubles, blocked evaluate).
    if (rb && rb.found === true) {
      let v = verdict(rb, value);
      if (v.ok) return { ok: true };
      if (rb.occludedBy) return { ok: false, reason: v.reason };
      // Rung 1: native setter + input/change/blur — the React/Angular commit.
      try {
        await page.evaluate(NATIVE_SET_SCRIPT, {
          kind: 'nativeSet',
          sel: fieldSelector(id),
          value
        });
        rb = await readBack();
        if (rb && rb.found === true) {
          v = verdict(rb, value);
          if (v.ok) return { ok: true };
          if (rb.occludedBy) return { ok: false, reason: v.reason };
        }
      } catch {
        // fall through to the typing rung
      }
      // Rung 2: click → select-all → per-character type.
      try {
        await locator.click();
        await locator.press('ControlOrMeta+a');
        await (locator as {
          pressSequentially(v: string, o: { delay: number }): Promise<unknown>;
        }).pressSequentially(value, { delay });
        rb = await readBack();
        if (rb && rb.found === true) {
          v = verdict(rb, value);
          if (v.ok) return { ok: true };
          if (rb.occludedBy) return { ok: false, reason: v.reason };
        }
      } catch {
        // fall through to the last rung
      }
      // Rung 3: page-scoped insertText into the focused field (CDP dispatch
      // inside the browser process — never the OS keyboard; the input-leak
      // guard's ban is on the qualified OS-level API, not this page-scoped use).
      try {
        const kb = (page as unknown as { keyboard?: { insertText: (v: string) => Promise<void> } })
          .keyboard;
        if (kb) {
          await kb.insertText(value);
          rb = await readBack();
          if (rb && rb.found === true) {
            v = verdict(rb, value);
            if (v.ok) return { ok: true };
            if (rb.occludedBy) return { ok: false, reason: v.reason };
          }
        }
      } catch {
        // the final verdict below reports the miss
      }
      return { ok: false, reason: v.reason };
    }
    return { ok: true };
  };

  const mainResult = await fillInScope(scope).catch(() => ({ ok: false }));
  if (mainResult.ok) return mainResult;
  // Main frame doesn't hold the field — try child frames (iCIMS).
  if (typeof scope.frames === 'function') {
    for (const frame of scope.frames()) {
      try {
        const r = await fillInScope(frame);
        if (r.ok) return r;
      } catch {
        // frame navigated away / cross-origin — try the next
      }
    }
  }
  return mainResult;
}

/** Attach a resume to the first empty file input on the page (if any). */
export async function attachResume(
  page: DP,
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
    // attrs (the locator doesn't give us the label directly).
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

/**
 * Issue #558 §3 (PR-3) — PRE-SUBMIT VERIFY. Pure decision the submit path
 * consults before any click: does the captured form page title match the row's
 * expected job title? A mismatch is a `form_mismatch` skip (never a blind
 * click onto the wrong posting). Lenient: a generic/company-only/short title
 * is NOT a mismatch — this only fires on a substantial title naming a
 * DIFFERENT role. The RESUME check is deliberately NON-blocking here: resume
 * correctness is enforced by the attachment step (attachResume uses the
 * store's resumePath and reports a missing/wrong file), and the established
 * #434 invariant is that the submit gate never double-refuses on a resume.
 */
export function preSubmitVerify(input: {
  formTitle: string;
  rowTitle: string;
  resumePath: string | null;
  resumeExists: boolean;
}): { ok: true } | { ok: false; reason: string } {
  // Resume-missing is surfaced by the attachment step, not a pre-submit skip.
  void input.resumePath;
  void input.resumeExists;
  const formTitle = (input.formTitle ?? '').trim();
  const rowTitle = (input.rowTitle ?? '').trim();
  if (!formTitle || !rowTitle) return { ok: true }; // no basis — never false-mismatch
  // Extract the significant tokens (len >= 3) from both titles.
  const tokens = (s: string): string[] =>
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3);
  const rowTokens = tokens(rowTitle);
  const formTokens = tokens(formTitle);
  // Lenient: a generic/short form title ('Apply', or one naming only a
  // company like 'Apply — Joko') is never grounds for a mismatch — the page
  // title is not a reliable role signal. A hard mismatch requires the form
  // title to name a RECOGNIZABLE ROLE that the row title does not.
  const ROLE_TOKENS = new Set([
    'engineer','developer','dev','manager','senior','junior','lead','analyst','designer',
    'accountant','barista','receptionist','associate','specialist','consultant','architect',
    'scientist','researcher','coordinator','administrator','recruiter','sales','support','test'
  ]);
  const formRoles = formTokens.filter((t) => ROLE_TOKENS.has(t));
  if (formRoles.length === 0) return { ok: true }; // no recognizable role named → no mismatch
  // A role token present in the form title but absent from the row title = a
  // DIFFERENT job (skip as form_mismatch).
  const conflictingRole = formRoles.find((r) => !rowTokens.includes(r));
  if (conflictingRole) {
    return {
      ok: false,
      reason: `form_mismatch: the form is for a different job (form title "${formTitle.slice(0, 80)}" names ${conflictingRole}, not "${rowTitle}")`
    };
  }
  return { ok: true };
}

/** Click the form's submit button. */
export async function clickSubmit(page: DP): Promise<{ ok: boolean; error?: string }> {
  const form = page.locator('form');
  if ((await form.count()) > 0) {
    // No .first() on the form handle: locator('form') already resolves to the
    // first match, and strict-mode off means the inner locator click targets
    // the first submit button. Some test doubles return null from .first(),
    // or expose a single flat locator with no nested .locator() — in that case
    // the submit button IS the form locator itself.
    const btn =
      typeof (form as unknown as { locator?: unknown }).locator === 'function'
        ? // r7 canary (r38 follow-up): the plain `button` arm matched the
          // TomSelect combobox buttons (role=combobox, type=button) — a
          // strict-mode 5-element violation threw before any click (measured
          // live: Delta Capita UNKNOWN_SUBMIT with the form fully prepared).
          // Real submit controls only: explicit submits + typeless buttons
          // (HTML default submit); the DOM-last match is the form's action
          // button (mid-form submit-styled buttons like Recruitee's
          // "Write it here instead" precede it).
          (() => {
            const l = form.locator('button[type=submit], input[type=submit], button:not([type])');
            return typeof (l as unknown as { last?: unknown }).last === 'function'
              ? (l as unknown as { last: () => typeof l }).last()
              : l;
          })()
        : form;
    if ((await btn.count()) > 0) {
      try {
        await btn.click({ timeout: 20_000 });
        return { ok: true };
      } catch {
        // Canary r8 (#463 defect E): the Recruitee form panel can COLLAPSE
        // mid-re-drive — the Send button sits 0×0 (aria-busy="false", fully
        // rendered) and the actionability click never lands (measured live:
        // the INFRA timeout with every fill verified on the form). The form
        // itself is still mounted with every committed value: fire the
        // browser's OWN submit path — requestSubmit() runs the same HTML5
        // validation the click would, with no pointer actionability. An
        // invalid form simply refuses (the honest state the evidence check
        // then reads); a valid form POSTs.
        await page.evaluate(REQUEST_SUBMIT_SCRIPT, 'form');
        return { ok: true };
      }
    }
    return { ok: false, error: 'no submit button' };
  }
  // r18 re-drive (#434): Ashby renders its application form WITHOUT a <form>
  // element at all (div[role=tabpanel] + button[type=submit]) — a formless
  // page is not a reason to give up. Fall back to the document-level submit
  // control; the page the user reviewed is the one this runs on.
  const docBtn = page
    .locator('[type=submit], button[type=submit], input[type=submit], button')
    .first();
  if ((await docBtn.count()) === 0) return { ok: false, error: 'no submit button' };
  await docBtn.click();
  return { ok: true };
}

/** ── Issue #451 — evidence-based submit verification ───────────────────────
 * A click completing the path is NOT evidence the ATS accepted the POST
 * (r20: the ledger said "Submitted ✓" while the live form sat filled and
 * unposted). After the click, the live page must show EVIDENCE:
 *  - navigation to a different URL (a confirmation route), or
 *  - DOM success markers, or
 *  - at minimum the form's absence with no validation errors.
 * Anything unverifiable is UNKNOWN — the #306 two-phase honesty. */

export interface PostSubmitEvidence {
  url: string;
  formPresent: boolean;
  success: boolean;
  errors: string[];
}

/** Self-contained in-page probe (page.evaluate serializes its source). */
export const POST_SUBMIT_EVIDENCE_SCRIPT = (): PostSubmitEvidence => {
  const url = window.location.href;
  const form = document.querySelector('form');
  const controls = document.querySelectorAll('input, textarea, select').length;
  const body = String(
    document.body?.innerText || document.body?.textContent || ''
  );
  const success =
    /(thank(s)? you|confirmation|application (has been )?(received|submitted|sent)|we('| a)?ll be in touch|your application has)/i.test(
      body
    );
  const errors = Array.from(
    document.querySelectorAll('[role=alert], .error, [class*="error" i], [aria-invalid="true"]')
  )
    .map((e) => (e.textContent || '').trim())
    .filter((t) => t.length > 0 && t.length < 300);
  return {
    url,
    formPresent: !!form || controls > 0,
    success,
    errors: errors.slice(0, 5)
  };
};

export type SubmitEvidenceVerdict = {
  kind: 'submitted' | 'failed' | 'unknown';
  reason?: string;
};

/** Pure verdict over the post-click evidence. `preUrl` is the page URL the
 * click was issued on.
 *
 * Issue #558 §3 (PR-1, confirmation-or-unknown): no submission is `submitted`
 * without a CAPTURED confirmation — confirmation text on the page (`success`),
 * or the authenticated submit outcome (the SAME submitting URL, form gone,
 * no validation errors). A bare navigation to a *different* URL with no
 * confirmation text is NOT acceptance evidence — it is `unknown` (never
 * `applied`; never fabricated). A captured submit POST rides beside the DOM
 * verdict but a POST alone never confirms (extends #505). */
export function submitEvidenceVerdict(
  preUrl: string,
  ev: PostSubmitEvidence | null | undefined
): SubmitEvidenceVerdict {
  if (!ev || typeof ev.url !== 'string') {
    return {
      kind: 'unknown',
      reason: 'no post-submit evidence could be read from the page'
    };
  }
  const sameUrl =
    ev.url.replace(/\/+$/, '') === preUrl.replace(/\/+$/, '');
  // Captured confirmation TEXT is the primary signal (any navigation or not).
  if (ev.success) return { kind: 'submitted', reason: 'confirmation text captured' };
  // The SAME submitting URL, form gone, no validation errors = accepted.
  if (sameUrl && !ev.formPresent && ev.errors.length === 0) return { kind: 'submitted' };
  // Navigated OFF the form. Only a destination that SIGNALS confirmation
  // (confirmation/thanks/success/applied in the path) is acceptance evidence;
  // any other navigation is unconfirmed (issue #558 §3 — never fabricated).
  if (!sameUrl) {
    if (/confirmation|thank|thanks|applied|success|received/i.test(ev.url)) {
      return { kind: 'submitted', reason: 'navigated to a confirmation URL' };
    }
    return {
      kind: 'unknown',
      reason: 'navigated away from the form but no confirmation text captured — acceptance unverified'
    };
  }
  if (ev.formPresent && ev.errors.length > 0) {
    return {
      kind: 'failed',
      reason: 'the form rejected the submission: ' + ev.errors.join(' | ')
    };
  }
  return {
    kind: 'unknown',
    reason:
      'the form is still present with no success or validation evidence — acceptance unverifiable'
  };
}

/** ── Round-43 (#463 verify) — submit-window POST capture ───────────────────
 * The cbs APAC round ended unknown-submit with NOTHING in the pipeline
 * recording whether the submit POST went out: the evidence ladder had no
 * network facts to read. The submit flow now captures the POST responses
 * from the click window and records them BESIDE the DOM verdict (the DOM
 * stays the decider; the network facts ride along). The URL is
 * query-stripped — tokens/secrets never reach the ledger. */

export interface CapturedPost {
  url: string;
  status: number;
}

export function formatSubmitPosts(posts: CapturedPost[]): string {
  if (posts.length === 0) return '';
  const shown = posts.slice(0, 3).map((p) => {
    let url = p.url;
    try {
      const u = new URL(url);
      url = `${u.origin}${u.pathname}`;
    } catch {
      url = url.split('?')[0] ?? url;
    }
    return `POST ${url} → ${p.status}`;
  });
  const more = posts.length > 3 ? ` (+${posts.length - 3} more)` : '';
  return shown.join('; ') + more;
}

/** In-page: the LIVE values of the required fields (by scraped id). A radio
 * group counts as filled when any radio with its name is checked; a field
 * whose primary handle misses falls back to the managed-widget mark (Ashby's
 * location answer is keyed by an orphan uuid — r19/r20). Resume ids are
 * skipped by the caller — the resume requirement is covered by attachment
 * (#449's field-ID rigor). */
/** Canary r8 (#463 defect E): the collapsed-panel submit fallback — fires the
 * browser's own submit path (HTML5 validation included) with no pointer
 * actionability. The caller runs it only after the actionability click timed
 * out, so this never double-submits a form the click already fired. */
export const REQUEST_SUBMIT_SCRIPT = (sel: string): boolean => {
  const f = document.querySelector(sel) as HTMLFormElement | null;
  if (!f) return false;
  if (typeof f.requestSubmit === 'function') f.requestSubmit();
  else f.submit();
  return true;
};

export const REQUIRED_EMPTY_SCRIPT = (a: {
  kind: string;
  ids: string[];
}): string[] => {
  const empties: string[] = [];
  for (const id of a.ids) {
    const idEsc = id.replace(/"/g, '\\"');
    let el = document.querySelector(
      '[name="' + idEsc + '"], [id="' + idEsc + '"]'
    ) as HTMLInputElement | null;
    if (!el) {
      el = document.querySelector('[data-jobly-managed-target="1"]') as
        | HTMLInputElement
        | null;
    }
    if (!el) continue; // not present on the page — presence gates live elsewhere
    if (el instanceof HTMLInputElement && el.type === 'radio') {
      const checked = document.querySelector(
        'input[type=radio][name="' + idEsc + '"]:checked'
      );
      if (!checked) empties.push(id);
      continue;
    }
    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      // Canary r7 (#463 defect C, second half): a checkbox carries
      // value="on" even UNCHECKED — the value-based emptiness check below
      // was blind to an unchecked required consent (the submission would go
      // out without it once the ladder lands). `checked` is the truth.
      // Canary r8: a multi-checkbox GROUP shares one name — querySelector
      // returned only the FIRST member (e.g. "AWS only", unchecked) while
      // the answered member ("Not applicable") sat checked further down the
      // group. The requirement is covered when ANY member is checked.
      const anyChecked = document.querySelector(
        'input[type=checkbox][name="' + idEsc + '"]:checked'
      );
      if (!anyChecked && !el.checked) empties.push(id);
      continue;
    }
    if (!(el.value ?? '').trim()) empties.push(id);
  }
  return empties;
};
