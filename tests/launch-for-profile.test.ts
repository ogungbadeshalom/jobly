import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  buildCdpLaunchArgsForProfile,
  resolveLaunchProfile,
  tryReattach,
  persistSession
} from '../src/main/profile-launch';
import { ProfileRegistry } from '../src/main/profile-registry';

/**
 * Issue #153 Phase 2 — launchForProfile wiring.
 *
 * launchForProfile(profileId): resolveProfile → pickFreePort →
 * buildCdpLaunchArgs(profile's user-data-dir) → spawn → waitForCdpEndpoint.
 *
 * These tests cover the deterministic parts (arg building + profile/dir
 * resolution + port wiring) without spawning a real browser. The full spawn
 * path is exercised by the existing apply-cdp.test.ts suite and the Windows
 * smoke test.
 */

describe('buildCdpLaunchArgsForProfile (#153 phase 2)', () => {
  it('builds args with the profile user-data-dir and an ephemeral port', () => {
    const args = buildCdpLaunchArgsForProfile(9229, 'C:\\profiles\\p1', { showBrowser: true });
    expect(args).toContain('--remote-debugging-port=9229');
    expect(args).toContain('--user-data-dir=C:\\profiles\\p1');
    expect(args).toContain('--no-first-run');
    expect(args).toContain('--start-maximized');
    expect(args.some((a) => a.includes('enable-automation'))).toBe(false);
  });

  it('visible flag false omits --start-maximized', () => {
    const args = buildCdpLaunchArgsForProfile(9229, 'C:\\p', { showBrowser: false });
    expect(args.some((a) => a.includes('start-maximized'))).toBe(false);
  });
});

describe('resolveLaunchProfile (#153 phase 2)', () => {
  it('resolves the default profile to the legacy dir and does not create records', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p-launch-'));
    try {
      const reg = { root } as unknown as ConstructorParameters<typeof Object>[0];
      void reg;
      const dir = resolveLaunchProfile({
        registryRoot: root,
        profileId: 'default',
        userChromeSourceDir: ''
      });
      expect(dir).toBe(path.join(root, 'chrome-profile'));
      expect(fs.existsSync(path.join(root, 'profiles.json'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves a named profile to its dir and touches lastUsedAt', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p-launch-'));
    try {
      const registry = new ProfileRegistry(root);
      const p = registry.createProfile('work');
      const dir = resolveLaunchProfile({
        registryRoot: root,
        profileId: p.id,
        userChromeSourceDir: ''
      });
      expect(dir).toBe(p.userDataDir);
      const after = registry.getProfile(p.id)!;
      expect(after.lastUsedAt).toBeGreaterThanOrEqual(p.lastUsedAt);
      expect(after.source).toBe('prior-run');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('session.json persistence (#153 phase 3 seam)', () => {
  it('persistSession writes and tryReattach reads back for the same profile', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p-session-'));
    try {
      persistSession(root, 'p1', 9345);
      const raw = JSON.parse(fs.readFileSync(path.join(root, 'session.json'), 'utf8'));
      expect(raw).toMatchObject({ profileId: 'p1', port: 9345 });
      // no browser on 9345 → tryReattach must return null (dead socket path)
      const endpoint = await tryReattach(root, 'p1');
      expect(endpoint).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('tryReattach returns null for a different profileId or missing file', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p-session-'));
    try {
      persistSession(root, 'other', 9346);
      expect(await tryReattach(root, 'p1')).toBeNull();
      const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'p-session-'));
      expect(await tryReattach(empty, 'p1')).toBeNull();
      fs.rmSync(empty, { recursive: true, force: true });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
