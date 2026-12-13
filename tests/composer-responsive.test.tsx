// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Issue #122: chat composer not responsive to window resize.
 *
 * Reproduced defect: `.composer` is `width:100%; max-width:760px; margin:0 auto`
 * inside `.chat`, which has no horizontal padding. Its sibling `.messages`
 * carries `padding:32px 48px`, so only the messages column gets a side gutter.
 * At window widths below ~856px the composer sits flush against the window's
 * right edge and the sidebar's left edge — no margin at all (measured
 * composer.right === innerWidth at 586px and 886px window widths).
 *
 * The fix keeps the centered 760px measure but guarantees responsive side
 * gutters at every window size (padding on the composer's box or its parent).
 */

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

function ruleBlock(selector: string): string {
  const re = new RegExp(`\\${selector}\\s*{([^}]*)}`, 'm');
  const m = css.match(re);
  if (!m) throw new Error(`CSS rule ${selector} not found`);
  return m[1];
}

describe('issue #122: composer responsiveness', () => {
  it('keeps the centered max-width measure on the composer', () => {
    const block = ruleBlock('.composer');
    expect(block).toMatch(/max-width/);
    expect(block).toMatch(/width:\s*100%/);
    expect(block).toMatch(/margin:\s*0 auto/);
  });

  it('gives the composer responsive side gutters so it never touches the window edges at small widths', () => {
    // The composer's containing column (.chat) must provide the side gutter —
    // fixed px padding is fine as long as it applies at every width (no media
    // query may remove it), because the composer is width:100% of that column.
    const chat = ruleBlock('.chat');
    expect(chat).toMatch(/padding(?:-left|-inline-start)?:/);
  });

  it('composer gutter cannot be removed by a media query (works at min and max window sizes)', () => {
    const mediaBlocks = css.match(/@media[^{]*{[\s\S]*?\n}/g) ?? [];
    for (const media of mediaBlocks) {
      expect(media).not.toMatch(/\.chat\s*{[^}]*padding(?:-left)?:\s*0/);
    }
  });
});
