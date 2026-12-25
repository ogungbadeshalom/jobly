/**
 * PR-G — input realism (docs/control-plane-safety-design.md §PR-G).
 * Tiered, PAGE-level human shaping: jittered mouse approach before first
 * interaction, per-char typing jitter on identity fields, insertText for long
 * textareas, a Workday combobox recipe, and a 20–60s page dwell. NO per-field
 * micro-pauses beyond the identity typing jitter.
 *
 * Determinism: all randomness and waiting flows through RealismDeps
 * (rng + delay) so tests assert BEHAVIOR (steps range, jitter bounds, dwell
 * window) with injected values, never exact timings.
 */

import { fieldSelector } from './field-selector';

/** Bounds shared with the tests. */
export const TYPE_JITTER_MIN_MS = 25;
export const TYPE_JITTER_MAX_MS = 70;
export const DWELL_MIN_MS = 20_000;
export const DWELL_MAX_MS = 60_000;
export const MOUSE_STEPS_MIN = 8;
export const MOUSE_STEPS_MAX = 20;

/** Injectable randomness + clock (test seam). rng defaults to Math.random. */
export interface RealismDeps {
  rng?: () => number;
  delay: (ms: number) => Promise<void>;
}

/** Production deps: real timers, Math.random. */
export const defaultRealismDeps = (): RealismDeps => ({
  delay: (ms) => new Promise((r) => setTimeout(r, ms))
});

/** Random int in [min, max] inclusive via the injected rng. */
export function jitterMs(rng: (() => number) | undefined, min: number, max: number): number {
  const r = rng ?? Math.random;
  return min + Math.floor(r() * (max - min + 1));
}

/** Page-level dwell: 20–60s, jittered (PR-G pacing). */
export function pageDwellMs(rng?: () => number): number {
  return jitterMs(rng, DWELL_MIN_MS, DWELL_MAX_MS);
}

/** Identity fields (name/email/phone) get per-char typing jitter. */
export function isIdentityField(id: string): boolean {
  return /name|email|phone/i.test(id);
}

interface MouseLike {
  move: (x: number, y: number, opts?: { steps?: number }) => Promise<unknown>;
  wheel: (dx: number, dy: number) => Promise<unknown>;
}

/**
 * Humanized mouse approach: a jittered curve of 8–20 small moves toward the
 * target area, then a couple of wheel scrolls. Best-effort — pages without a
 * mouse handle (some test doubles) return false and the caller just acts.
 */
export async function humanizeMouse(
  page: { mouse?: MouseLike },
  deps: RealismDeps
): Promise<boolean> {
  const mouse = page.mouse;
  if (!mouse || typeof mouse.move !== 'function' || typeof mouse.wheel !== 'function') {
    return false;
  }
  const rng = deps.rng ?? Math.random;
  const steps = jitterMs(rng, MOUSE_STEPS_MIN, MOUSE_STEPS_MAX);
  // Jittered curve: drift from a start point toward a mid-page target with
  // small per-step offsets. Coordinates are heuristic — the goal is the
  // movement pattern, not landing on a real element.
  let x = 40 + rng() * 200;
  let y = 40 + rng() * 160;
  const tx = 300 + rng() * 400;
  const ty = 200 + rng() * 300;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const jx = (rng() - 0.5) * 12;
    const jy = (rng() - 0.5) * 12;
    await mouse.move(tx * t + x * (1 - t) + jx, ty * t + y * (1 - t) + jy);
    await deps.delay(8 + Math.floor(rng() * 30));
  }
  for (let w = 0; w < 2; w++) {
    await mouse.wheel(0, 120 + Math.floor(rng() * 240));
    await deps.delay(150 + Math.floor(rng() * 350));
  }
  return true;
}

/** Same escape rule as driver.ts's cssEscape (kept local: no import cycle). */
function cssEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
}

interface ComboboxLocator {
  count(): Promise<number>;
  click(opts?: { timeout?: number }): Promise<unknown>;
  getAttribute(name: string): Promise<string | null>;
  pressSequentially?(value: string, opts?: { delay?: number }): Promise<unknown>;
  press(key: string): Promise<unknown>;
  locator(selector: string): { count(): Promise<number> };
  first(): ComboboxLocator;
}

/**
 * Workday combobox recipe (PR-G): click → type → wait for the listbox to
 * populate → Enter. Never a selectOption-style shortcut. Returns false when
 * the field isn't a combobox so the caller falls back to the normal fill.
 */
export async function fillWorkdayCombobox(
  page: { locator(sel: string): ComboboxLocator },
  id: string,
  value: string,
  deps: RealismDeps
): Promise<boolean> {
  const rng = deps.rng ?? Math.random;
  // Issue #434: shared attribute-form selector (valid for ANY id — the old
  // #… half was invalid CSS for digit-leading ids like Ashby's UUID handles).
  const locator = page.locator(fieldSelector(id)).first();
  if ((await locator.count()) === 0) return false;
  if ((await locator.getAttribute('role')) !== 'combobox') return false;
  const seq = locator.pressSequentially;
  if (!seq) return false;
  await locator.click({ timeout: 5_000 }).catch(() => {});
  await seq.call(locator, value, {
    delay: jitterMs(rng, TYPE_JITTER_MIN_MS, TYPE_JITTER_MAX_MS)
  });
  // Wait for the listbox options to render (Workday fetches them async).
  const options = locator.locator('[role="option"]');
  for (let poll = 0; poll < 20; poll++) {
    if ((await options.count()) > 0) break;
    await deps.delay(150);
  }
  await locator.press('Enter');
  return true;
}
