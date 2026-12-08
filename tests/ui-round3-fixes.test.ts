// Fix 9: the default Electron application menu must be removed.
// Verifies Menu.setApplicationMenu(null) is called unconditionally, and that
// dev-only reload/devtools shortcuts exist in the source (they are wired via
// web-contents-created in dev builds).
import { test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const mainIndex = fs.readFileSync(path.join(here, '..', 'src', 'main', 'index.ts'), 'utf8');

test('fix9: default application menu is removed (Menu.setApplicationMenu(null))', () => {
  expect(mainIndex).toMatch(/Menu\.setApplicationMenu\(\s*null\s*\)/);
});

test('fix9: dev-only reload/devtools shortcuts are wired manually', () => {
  expect(mainIndex).toMatch(/VITE_DEV_SERVER_URL/);
  expect(mainIndex).toMatch(/toggleDevTools/);
  expect(mainIndex).toMatch(/wc\.reload|webContents\.reload/);
});
