import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore } from '../src/main/settings-store';
import {
  shouldAutoSubmitWithReviewPref,
  autoSubmitGateVerdict
} from '../src/main/autonomy';

/**
 * C-Hybrid Phase 1, Task 2 — auto-submit default + strengthened gate.
 * reviewBeforeSubmit defaults to FALSE (auto-submit on). The gate REFUSES
 * when unansweredRequired.length > 0 or forbidden-field ASK_USER results
 * exist → the row routes to NEEDS_USER (awaiting-review + persisted blocker)
 * instead of submitting. Forbidden fields ALWAYS resolve ASK_USER regardless
 * of the toggle (closed vocabulary hard rule).
 */

const dirs: string[] = [];
async function tmpStore(): Promise<SettingsStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-autosubmit-test-'));
  dirs.push(dir);
  return SettingsStore.create(join(dir, 'settings.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('reviewBeforeSubmit preference', () => {
  it('defaults to FALSE (auto-submit on)', async () => {
    const s = await tmpStore();
    expect(s.getReviewBeforeSubmit()).toBe(false);
  });

  it('persists the toggle across reload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-autosubmit-persist-'));
    dirs.push(dir);
    const dbPath = join(dir, 'settings.db');
    const s1 = await SettingsStore.create(dbPath);
    s1.setReviewBeforeSubmit(true);
    s1.close();
    const s2 = await SettingsStore.create(dbPath);
    expect(s2.getReviewBeforeSubmit()).toBe(true);
  });
});

describe('auto-submit wrapper gate', () => {
  it('reviewBeforeSubmit=false → submits without review when the gate is clean', () => {
    expect(shouldAutoSubmitWithReviewPref(false, [])).toBe(true);
  });

  it('reviewBeforeSubmit=true → never auto-submits (review gate as today)', () => {
    expect(shouldAutoSubmitWithReviewPref(true, [])).toBe(false);
  });

  it('unansweredRequired > 0 → the gate refuses even with auto-submit on', () => {
    expect(shouldAutoSubmitWithReviewPref(false, ['Why us?'])).toBe(false);
  });

  it('forbidden ASK_USER fields → the gate refuses even with auto-submit on', () => {
    expect(autoSubmitGateVerdict(false, [], ['gender'])).toBe('needs-user');
    expect(autoSubmitGateVerdict(false, ['Why us?'], [])).toBe('needs-user');
    expect(autoSubmitGateVerdict(false, [], [])).toBe('submit');
    expect(autoSubmitGateVerdict(true, [], [])).toBe('review');
  });
});
