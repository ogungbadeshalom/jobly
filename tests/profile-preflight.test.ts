import { describe, it, expect, afterEach } from 'vitest';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isProfileDirLocked, PROFILE_IN_USE_BLOCK } from '../src/main/profile-lock';
import { applyClarifyingReply, applyStartNarration } from '../src/main/chat';

/**
 * Actify replication #4 — profile-in-use pre-flight. BEFORE a run starts,
 * the designated Chrome profile snapshot dir is checked for Chrome's
 * Singleton* lock files; a locked dir blocks the start with a clear
 * message instead of discovering it as a mid-run failure on job 1.
 * Pure file ops (mirrors profile-session.ts conventions).
 */

const root = join(tmpdir(), `jobly-preflight-${process.pid}-${Date.now()}`);
afterEach(() => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // best-effort temp cleanup
  }
});

describe('isProfileDirLocked', () => {
  it('is false for a missing dir', () => {
    expect(isProfileDirLocked(join(root, 'nope'))).toBe(false);
  });

  it('is false for a fresh (unlocked) profile dir', () => {
    const dir = join(root, 'fresh');
    mkdirSync(dir, { recursive: true });
    expect(isProfileDirLocked(dir)).toBe(false);
  });

  it('is true when a SingletonLock file exists (locked by a live browser)', () => {
    const dir = join(root, 'locked');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SingletonLock'), 'x');
    expect(isProfileDirLocked(dir)).toBe(true);
  });

  it('is true for any Singleton* lock artifact (Cookie/Socket)', () => {
    const dir = join(root, 'locked2');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SingletonCookie'), 'x');
    expect(isProfileDirLocked(dir)).toBe(true);
  });
});

describe('PROFILE_IN_USE_BLOCK + applyStartNarration', () => {
  it('blocked outcome carries the profile-in-use marker', () => {
    expect(PROFILE_IN_USE_BLOCK).toBe('profile-in-use');
  });

  it('narrates the pre-flight blocker with a next step (act-or-ask)', () => {
    const text = applyStartNarration({
      ok: false,
      blocked: [PROFILE_IN_USE_BLOCK],
      error: 'chrome profile in use'
    });
    expect(text).toContain('Chrome profile in use');
    expect(text).toContain('close');
    expect(text.trim().endsWith('?')).toBe(true);
  });

  // Issue #376: the Applications panel is a read-only ledger now — failure
  // narration must not point at its removed "Start applying" button.
  it('failure narration points at chat apply intent, not the dead panel button', () => {
    const text = applyStartNarration({ ok: false, error: 'boom' });
    expect(text).not.toMatch(/Start applying|Applications panel/i);
    expect(text).toMatch(/chat|ask me|say/i);
    expect(text).toContain('boom');
  });

  it('clarifying reply points at chat apply intent, not the dead panel button', () => {
    const text = applyClarifyingReply();
    expect(text).not.toMatch(/Start applying|Applications panel/i);
    expect(text).toMatch(/chat|ask me|say/i);
  });
});
