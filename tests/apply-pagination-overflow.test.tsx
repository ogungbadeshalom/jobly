// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Issue #279: Applications panel pagination controls overflow the panel edge
 * (pop off).
 *
 * Root cause (measured from the shipped CSS):
 *  - `.apply-pagination` is a non-wrapping flex row (up to 9 items: ‹ + 5
 *    numbers + 2 "…" gaps + ›) whose buttons are min-width 26px + padding,
 *    so the nav's min-content width is ~260-300px.
 *  - `.apply-pagination-wrap` centers the nav with `justify-content: center`
 *    (unsafe centering): when the panel is narrower than the nav, the nav
 *    spills past BOTH edges of the panel — the reported "popping off" look.
 *  - `.apply-panel-tab` is `overflow: visible`, so nothing clips it either.
 *
 * The window has no minimum size (src/main/index.ts) and the sidebar can
 * shrink to a 56px rail, so panels narrower than the nav are reachable
 * (e.g. ~500px-wide window with a wide 420px sidebar → ~560px main pane,
 * panel content ~512px is fine, but at 400px window the pane is 344px and
 * the nav overflows).
 *
 * Fix contract (tests read the shipped stylesheet, mirroring
 * composer-responsive.test.tsx — jsdom does no layout):
 *  1. The nav wraps (`flex-wrap`) or scrolls (`overflow-x`) instead of
 *     overflowing — the wrap element must constrain its child.
 *  2. Centering must be safe: with wrap, `justify-content: center` centers
 *     the wrapped lines without spilling.
 *  3. Page-number buttons must not carry a fixed min-width that blocks
 *     shrinking (wide numbered buttons keep min-width; shrinkage comes from
 *     wrap, so keep the min-width small and let the row wrap).
 *  4. The panel itself must not let the nav push past its edge: the wrap
 *     element is a flex child of the panel column and carries min-width 0.
 */

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

function ruleBlock(selector: string): string {
  const re = new RegExp(`\\${selector}\\s*{([^}]*)}`, 'm');
  const m = css.match(re);
  if (!m) throw new Error(`CSS rule ${selector} not found`);
  return m[1];
}

describe('issue #279: pagination controls stay inside the panel', () => {
  it('the pagination wrap constrains its nav (no unbounded min-content width)', () => {
    const wrap = ruleBlock('.apply-pagination-wrap');
    // The wrap must allow the nav to shrink/wrap: a plain `display:flex` +
    // `justify-content:center` without min-width:0 lets an un-wrappable nav
    // push past the panel edge. Accept either min-width:0 on the wrap or a
    // grid/single-column layout that cannot overflow.
    const constrains =
      /min-width:\s*0/.test(wrap) ||
      /overflow(?:-x)?:\s*(auto|hidden|scroll)/.test(wrap) ||
      /max-width:\s*100%/.test(wrap);
    expect(constrains, `.apply-pagination-wrap must constrain its child; got: ${wrap}`).toBe(true);
  });

  it('the nav itself wraps instead of spilling past both edges', () => {
    const nav = ruleBlock('.apply-pagination');
    expect(nav, '.apply-pagination must set flex-wrap so long page windows wrap within the footer').toMatch(
      /flex-wrap:\s*wrap/
    );
  });

  it('the tab panel cannot paint its children past its own edge', () => {
    const tab = ruleBlock('.apply-panel.apply-panel-tab');
    // overflow:visible lets the un-wrapped nav draw outside the panel border.
    // The fix keeps clipping to the panel so a worst-case child can never
    // "pop off" the edge.
    expect(tab).toMatch(/overflow(?:-x)?:\s*(auto|hidden|clip|scroll)/);
  });
});
