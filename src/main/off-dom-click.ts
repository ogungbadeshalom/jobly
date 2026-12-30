/**
 * Issue #528 — Actify delta 4: the off-DOM UI fallback rung (pure core).
 *
 * When the blocking UI is OUTSIDE the browser DOM (system sheets, OTP/captive
 * interstitials the page cannot see), the fallback is: screenshot → vision model →
 * normalized [0,1000] coordinates → OS-level click, behind an explicit capability
 * permission (docs/RESEARCH-actify-form-fill-method.md §2.4/§3.4). This module is
 * the PURE, dependency-free core: the feature-flag gate, the prompt builder, the
 * reply decoder, and the [0,1000] → screen-pixel normalizer. The vision-model call
 * and the OS click live in the caller, injected, so nothing here touches the
 * network or the OS.
 *
 * OFF BY DEFAULT: `offDomClickEnabled` never returns true unless the caller sets
 * the explicit `JOBLY_OFF_DOM_CLICK` flag — no OS-level clicks by default (constraint).
 */

export const OFF_DOM_CLICK_FLAG = 'JOBLY_OFF_DOM_CLICK';

/** The feature-flag gate. OFF unless the explicit flag is set to a truthy value. */
export function offDomClickEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = env[OFF_DOM_CLICK_FLAG];
  return !!v && v.trim() !== '';
}

/** A decoded vision reply: confirm a dialog (click a point) / a code / none. */
export type VisionStep =
  | { dialog: 'confirm'; point: { x: number; y: number }; code: null }
  | { dialog: 'code'; point: null; code: string }
  | { dialog: 'none'; point: null; code: null };

/** Coordinate bounds for the vision model's answer (0..1000 relative to shot). */
const NORM_MIN = 0;
const NORM_MAX = 1000;

/** Build the vision prompt: a data-uri screenshot + instruction, demanding JSON
 * with [0,1000] normalized coordinates (the shape from Actify's OTP scraper). */
export function buildVisionPrompt(screenshotDataUri: string, instruction: string): string {
  return [
    'You are looking at a screenshot of the user\'s screen. Dismiss the blocking dialog.',
    `Instruction: ${instruction}`,
    'Reply ONLY JSON of the shape:',
    '{"dialog":"confirm"|"code"|"none","allow":[x,y]|null,"code":"…"}',
    'All coordinates are integers in [0,1000] relative to the screenshot. Be precise — point at the exact center of the button.',
    'Image: ' + screenshotDataUri,
  ].join('\n');
}

function isIntInRange(n: unknown, lo: number, hi: number): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi;
}

/** Decode + validate the vision model's JSON reply. Null when it does not match
 * the expected shape or a coordinate is out of range. */
export function parseVisionReply(reply: string): VisionStep | null {
  let obj: unknown;
  try {
    obj = JSON.parse(reply);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as { dialog?: unknown; allow?: unknown; code?: unknown };
  const dialog = o.dialog;
  if (dialog === 'none') return { dialog: 'none', point: null, code: null };
  if (dialog === 'code' && typeof o.code === 'string') {
    return { dialog: 'code', point: null, code: o.code };
  }
  if (dialog === 'confirm') {
    const allow = o.allow;
    if (
      Array.isArray(allow) &&
      allow.length === 2 &&
      isIntInRange(allow[0], NORM_MIN, NORM_MAX) &&
      isIntInRange(allow[1], NORM_MIN, NORM_MAX)
    ) {
      return { dialog: 'confirm', point: { x: allow[0], y: allow[1] }, code: null };
    }
    return { dialog: 'confirm', point: null, code: null };
  }
  return null;
}

/** Map a [0,1000] normalized coordinate to real screen pixels for a viewport,
 * clamped to the viewport bounds. */
export function normalizeToScreenCoord(
  norm: { x: number; y: number },
  viewportW: number,
  viewportH: number
): { x: number; y: number } {
  const clampW = viewportW <= 0 ? 0 : viewportW;
  const clampH = viewportH <= 0 ? 0 : viewportH;
  return {
    x: Math.max(0, Math.min(clampW, Math.round((norm.x / NORM_MAX) * clampW))),
    y: Math.max(0, Math.min(clampH, Math.round((norm.y / NORM_MAX) * clampH))),
  };
}