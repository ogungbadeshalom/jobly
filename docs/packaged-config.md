# Packaged build configuration — notes

What ships inside the packaged jobly build, where it lands, and how to
verify a rebuild. Owner decision (2026-12-26): **browser-use is the
mandated apply driver — a packaged build must never silently degrade to
CDP.**

## extraResources (package.json `build.extraResources`)

| Source (repo)              | Lands at `<resources>/…`   | What it is |
| -------------------------- | -------------------------- | ---------- |
| `resources/jobly.env`      | `jobly.env`                | Gateway env file — gitignored, never committed (see `src/main/config.ts`). |
| `resources/jobly.env.example` | `jobly.env.example`     | Template for the above. |
| `resources/icon.png`       | `icon.png`                 | App icon source. |
| `dist/browser-use-sidecar/` | `browser-use-sidecar/`    | **The PyInstaller browser-use sidecar exe** (`browser-use-sidecar.exe`) — the form-interaction mechanism the apply agent is mandated to use. Built locally from `browser-use-sidecar/build-sidecar.py`; `dist/` is gitignored, so this must be rebuilt before every `npm run dist`. |

## Sidecar path resolution (`sidecarPath()` in `src/main/drivers/browser-use-driver.ts`)

Resolution order:

1. `JOBBY_BROWSER_USE_SIDECAR` env override (tests / dev).
2. **Packaged:** `<resourcesPath>/browser-use-sidecar/browser-use-sidecar.exe` —
   the extraResources target. `process.resourcesPath` exists inside Electron
   (dev and packaged); a plain-node process (tests) skips this rung unless the
   test sets it.
3. **Dev fallback:** `<cwd>/dist/browser-use-sidecar/browser-use-sidecar.exe` —
   the locally built bundle.

If the probe still finds no sidecar, `createDriver` falls back to `cdp` with a
logged warning — after this change that can only mean the bundle was not built
before packaging, which step 3 of the rebuild verification makes loud.

## Rebuild verification (every packaged release)

1. **Build the sidecar** (Python env required):
   `python browser-use-sidecar/build-sidecar.py` →
   `dist/browser-use-sidecar/browser-use-sidecar.exe` must exist.
2. **Package:** `npm run dist` (electron-vite build + electron-builder --win).
   electron-builder copies `dist/browser-use-sidecar/` into the installer's
   `resources/` — a MISSING bundle fails the packaging step loudly (the
   extraResources `from` path does not exist), it can no longer be skipped
   silently.
3. **Verify the installed app**:
   - `<install>/resources/browser-use-sidecar/browser-use-sidecar.exe` exists;
   - launch the app and start an apply run — the driver log must show the
     browser-use capability probe answering `available` (no
     `unavailable — falling back to primary 'cdp'` line).
4. The health probe itself stays test-pinned (`tests/browser-use-driver.test.ts`):
   packaged-path resolution, dev fallback, env override, and the
   missing/unresponsive probe verdicts.
