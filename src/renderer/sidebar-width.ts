// Issue #138: draggable sidebar/main-chat divider — width bounds + persistence
// helpers. Pure functions so the resize math is testable without the DOM.

export const DEFAULT_SIDEBAR_WIDTH = 240;
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 420;

/** Clamp a width in px to the splitter's bounds. */
export function clampSidebarWidth(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, px));
}

/**
 * Parse a persisted width (getPreference may return a number, a numeric
 * string, garbage, or null). Out-of-bounds values clamp rather than apply,
 * so a corrupted preference can never break the layout.
 */
export function parseSidebarWidth(value: unknown): number {
  if (value === null || value === undefined) return DEFAULT_SIDEBAR_WIDTH;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) return DEFAULT_SIDEBAR_WIDTH;
  return clampSidebarWidth(n);
}
