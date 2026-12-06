import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Static modal dimensions: settings + onboarding modals must keep a fixed
 * height so switching tabs / wizard steps does not resize the modal.
 * Content areas scroll internally (.tab-panel overflow-y: auto).
 */

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

function ruleBlock(selector: string): string {
  const re = new RegExp(`\\${selector.replace('.', '.')}\\s*{([^}]*)}`, 'm');
  const m = css.match(re);
  if (!m) throw new Error(`CSS rule ${selector} not found`);
  return m[1];
}

describe('static modal dimensions', () => {
  it('settings-modal has a fixed height (not just max-height)', () => {
    const block = ruleBlock('.settings-modal');
    expect(block).toMatch(/(^|[^-])height:\s*\d/);
  });

  it('onboarding-modal has a fixed height (not just max-height)', () => {
    const block = ruleBlock('.onboarding-modal');
    expect(block).toMatch(/(^|[^-])height:\s*\d/);
  });

  it('tab-panel scrolls its content', () => {
    const block = ruleBlock('.tab-panel');
    expect(block).toMatch(/overflow(-y)?:\s*(auto|scroll|hidden)/);
  });
});
