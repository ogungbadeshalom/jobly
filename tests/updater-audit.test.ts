import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * BUG-4 audit — auto-update reliability end-to-end (issue #262).
 *
 * Two proven failure modes shipped the updater broken:
 *
 * 1. Feed/integrity mismatch at publish time: the repo never pinned
 *    build.win.artifactName, so electron-builder's default NSIS artifact
 *    name ("jobly Setup 0.4.2.exe" — with spaces) was produced locally while
 *    GitHub release assets mangle spaces to dots. Every release then needed
 *    a manual latest.yml fix, and the v0.4.1/v0.4.2 "fixes" rewrote the URL
 *    with hyphens. electron-updater fetches latest.yml fine (detection
 *    works), then every download 404s — apply-on-restart can never happen.
 *    Verified live: v0.4.2/v0.4.1 yml → jobly-Setup-*.exe = 404 while the
 *    actual asset jobly.Setup.*.exe = 200; v0.3.7/v0.3.8 yml →
 *    "jobly Setup *.exe" (spaces) = 404.
 *
 * 2. main lost the updater entirely: the release line (v0.4.2 tag) carries
 *    electron-updater + src/main/updater.ts + update:* IPC + build.publish,
 *    but main never merged it back — a release cut from main would ship
 *    with no update mechanism at all.
 */

const repoRoot = join(__dirname, '..');

describe('BUG-4 fix: updater exists on main (was lost in the release flow)', () => {
  it('src/main/updater.ts exists', () => {
    expect(() => readFileSync(join(repoRoot, 'src', 'main', 'updater.ts'))).not.toThrow();
  });

  it('main process wires the updater (initUpdater / update:* IPC)', () => {
    const main = readFileSync(join(repoRoot, 'src', 'main', 'index.ts'), 'utf8');
    expect(main).toMatch(/initUpdater|UpdateService/);
    expect(main).toMatch(/['"]update:(get-state|check|install)['"]/);
  });

  it('electron-updater is a declared dependency', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(deps['electron-updater']).toBeDefined();
  });

  it('build.publish config exists so latest.yml is generated with the right provider', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    const publish = pkg.build?.publish;
    expect(publish).toBeDefined();
    const provider = typeof publish === 'string' ? publish : publish.provider;
    expect(provider).toBe('github');
  });
});

describe('BUG-4 fix: artifact name is space-free at the source (root cause)', () => {
  // electron-builder's default NSIS artifact name is
  // "${productName} Setup ${version}.exe" — spaces are fine on disk, but
  // GitHub renames the uploaded asset (spaces → dots) and electron-updater
  // then downloads the yml-named file that no longer exists. Pinning a
  // space-free artifactName makes the locally-built artifact byte-identical
  // in name to the GitHub asset, so latest.yml can never drift from the
  // published asset name again.
  it('package.json build.win.artifactName contains no spaces', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    const artifactName =
      pkg.build?.artifactName ?? pkg.build?.win?.artifactName ?? pkg.build?.nsis?.artifactName;
    expect(artifactName).toBeDefined();
    expect(artifactName).not.toMatch(/\s/);
  });

  it('uses the dotted form that matches the GitHub-mangled assets actually published', () => {
    // v0.4.0/v0.3.9 published assets are literally "jobly.Setup.<v>.exe";
    // the pinned name must produce exactly that spelling.
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    expect(pkg.build.win.artifactName).toBe('jobly.Setup.${version}.exe');
  });
});
