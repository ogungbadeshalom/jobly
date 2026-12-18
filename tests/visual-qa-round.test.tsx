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
 *
 * Reconciled with main (ffcd2b3): the plain-text styling now lives on the
 * dedicated `.assistant-text` / `.assistant-actions` classes instead of a
 * bubble-transparent override.
 */

describe('defect V1: assistant replies are plain text, not bubbles', () => {
  const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

  it('user messages keep the accent (blue) bubble, right-aligned', () => {
    expect(css).toMatch(/\.msg\.user\s*{[^}]*justify-content:\s*flex-end/);
    expect(css).toMatch(/\.msg\.user \.bubble\s*{[^}]*background:\s*var\(--accent\)/);
  });

  it('assistant text has NO bubble background or border (plain text on surface)', () => {
    const body = css.match(/\.assistant-text\s*{([^}]*)}/)?.[1] ?? '';
    expect(body, 'assistant text must be transparent (plain text)').toContain('background: transparent');
    expect(body).not.toMatch(/border:\s*1px/);
    expect(body).not.toMatch(/background:\s*var\(/);
  });

  it('action row sits under the AI text with ghost buttons', () => {
    expect(css).toMatch(/\.assistant-actions\s*{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.assistant-actions button\s*{[^}]*background:\s*transparent/);
  });
});
