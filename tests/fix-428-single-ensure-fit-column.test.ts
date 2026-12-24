import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Issue #428 (NIT): src/main/apply-queue.ts declared `private
 * ensureFitScoreColumn()` TWICE — two identical copies (accidental
 * copy-paste of the #155 migration). The second silently shadows the first
 * and esbuild emits `Duplicate member "ensureFitScoreColumn" in class body`
 * on every build. This test pins the class to exactly one definition.
 */

describe('#428 — exactly one ensureFitScoreColumn definition', () => {
  it('apply-queue.ts declares private ensureFitScoreColumn once (no esbuild duplicate-member warning)', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-queue.ts'), 'utf8');
    const defs = src.match(/private ensureFitScoreColumn\(/g) ?? [];
    expect(defs.length).toBe(1);
  });
});
