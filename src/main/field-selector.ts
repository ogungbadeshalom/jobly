/**
 * Issue #434 (e2e-qa r17, CRITICAL): the ONE selector that reaches a scraped
 * field id, shared by fillOne and the PR-F readback ladder so the fill path
 * and the verify path can never drift apart.
 *
 * Attribute form ONLY: `[name="<id>"], [id="<id>"]`. The previous
 * `[name="<id>"], #<id>` alternative broke real forms: an id selector cannot
 * start with a digit in CSS, and Ashby's custom-question handles are UUIDs
 * (e.g. id="69fc95e0-…") — `page.locator('[name="…"], #69fc95e0-…')` THREW
 * for every digit-leading UUID, so Ashby long-answer (essay) fields could
 * never be filled and those submissions always ended needs-human. Quoted
 * attribute selectors accept any id value.
 */

/** CSS escape usable in Node (CSS.escape is a browser-only global). */
function cssEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
}

/** The locator that reaches a field scraped under `id` (name or id attr). */
export function fieldSelector(id: string): string {
  const q = cssEscape(id);
  return `[name="${q}"], [id="${q}"]`;
}
