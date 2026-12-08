import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Full visual QA round (session 7d1a9673) — regression tests for defects
 * found while driving the packaged app visually.
 *
 * Defect V1: AI replies rendered in a bubbled card, but the spec says
 * assistant replies are PLAIN TEXT on the background (user messages keep
 * blue bubbles, right-aligned). Action row sits under the AI text.
 */

describe('defect V1: assistant replies are plain text, not bubbles', () => {
  const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

  it('user messages keep the accent (blue) bubble, right-aligned', () => {
    expect(css).toMatch(/\.msg\.user\s*{[^}]*justify-content:\s*flex-end/);
    expect(css).toMatch(/\.msg\.user \.bubble\s*{[^}]*background:\s*var\(--accent\)/);
  });

  it('assistant messages have NO bubble background or border', () => {
    const body = css.match(/\.msg\.assistant \.bubble\s*{([^}]*)}/)?.[1] ?? '';
    expect(body, 'assistant bubble must be transparent (plain text)').toContain('background: transparent');
    expect(body).toContain('border: none');
    expect(body).not.toMatch(/background:\s*var\(/);
    expect(body).not.toMatch(/border:\s*1px/);
  });
});
