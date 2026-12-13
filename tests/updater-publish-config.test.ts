/**
 * Issue #118 reproduction: the electron-builder config must declare a
 * `publish` block so every build emits latest.yml + the NSIS artifact into
 * GitHub Releases. Without it, electron-updater's feed
 * (releases/latest/download/latest.yml) 404s and no update prompt ever
 * fires — verified on the v0.3.3/v0.3.4 release pages (only the .exe is
 * published, no latest.yml).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

describe('electron-builder publish config (issue #118)', () => {
  it('declares a github publish provider for ogungbadeshalom/jobly', () => {
    expect(pkg.build.publish).toEqual({
      provider: 'github',
      owner: 'ogungbadeshalom',
      repo: 'jobly'
    });
  });

  it('uses the same engraved repo constant as the updater feed URL', async () => {
    const { GITHUB_REPO } = await import('../src/main/updater');
    expect(pkg.build.publish.owner + '/' + pkg.build.publish.repo).toBe(GITHUB_REPO);
  });
});
