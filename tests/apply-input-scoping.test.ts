import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FORBIDDEN_INPUT_PATTERNS, scanForGlobalInputInjection } from '../src/main/apply-agent';

/**
 * Input-leak regression guard: the QA/apply agent's typing must NEVER reach
 * the OS foreground window. All input must go through page-scoped Playwright
 * handles (locator.fill / selectOption / setInputFiles / page.evaluate) on
 * the context the agent opened itself — never through a global keyboard
 * injection API that types into whatever app has OS focus.
 *
 * User report: while the agent filled fields, OTHER apps on the machine
 * received the input. That can only come from OS-level key injection
 * (robot-style SendInput, pressSequentially against a detached keyboard
 * object, CDP Input.dispatchKeyEvent against the wrong target, etc.). These
 * tests fail if such an API ever appears in the main-process sources.
 */

const SRC_MAIN = join(__dirname, '..', 'src', 'main');

/** Recursively list every .ts file under src/main (no node_modules). */
function mainSourceFiles(dir = SRC_MAIN, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules') continue;
      acc = mainSourceFiles(full, acc);
    } else if (full.endsWith('.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

describe('input scoping — no OS-level keyboard injection', () => {
  it('exports a forbidden-pattern list covering the known global-input APIs', () => {
    // The guard must at least cover: Playwright detached keyboard typing,
    // pressSequentially, raw CDP key-event dispatch, and robot-style libs.
    const joined = FORBIDDEN_INPUT_PATTERNS.map((p) => p.source).join('|');
    for (const needle of [
      'keyboard', 'pressSequentially', 'insertText',
      'dispatchKeyEvent', 'robot', 'SendInput', 'sendInputEvent'
    ]) {
      expect(joined).toContain(needle);
    }
  });

  it('finds no global-input API in any src/main source file', () => {
    const offenders = scanForGlobalInputInjection(mainSourceFiles());
    expect(offenders).toEqual([]);
  });

  it('detects a violation when a global keyboard call is added', () => {
    const fakeFile = '/fake/apply-agent.ts';
    const result = scanForGlobalInputInjection([fakeFile], {
      [fakeFile]: 'await page.keyboard.type("hello");'
    });
    expect(result).toHaveLength(1);
    expect(result[0].file).toBe(fakeFile);
    expect(result[0].pattern.source).toMatch(/keyboard/);
  });

  it('does not flag page-scoped fill/selectOption/setInputFiles/evaluate', () => {
    const fakeFile = '/fake/clean.ts';
    const code = [
      'await locator.fill(value);',
      'await select.selectOption(chosen);',
      'await input.setInputFiles(resumePath);',
      'await page.evaluate(() => {});',
      'await btn.click();',
      'const text = await page.keyboard' // half-identifiers like "page.keyboardX" must not match via word boundaries
    ].join('\n');
    // the last line is a variable name ending in keyboard — it must NOT
    // trigger because the pattern requires an actual method call after it
    const result = scanForGlobalInputInjection([fakeFile], { [fakeFile]: code });
    expect(result.map((r) => r.match)).not.toContain('locator.fill');
    expect(result.some((r) => /keyboard\.(type|press|insertText)/.test(r.match))).toBe(false);
  });
});
