# browser-use-sidecar

The Python sidecar behind jobly's `browser-use` Driver
(`src/main/drivers/browser-use-driver.ts`).

## Hard constraint (immutable, owner directive)

**NO LLM loop. NO autonomous agent.** This sidecar executes the
closed-vocabulary operations jobly's deterministic engine sends over stdio,
verbatim. It never decides what to do next. (browser-use 1.0 removed its
public no-LLM page API — `BrowserSession`, `navigate_to`, etc. raise
"removed" errors and only the autonomous LLM agent loop drives pages — so
the sidecar uses Playwright directly, the same `connect_over_cdp` primitive
browser-use wraps, with the closed vocabulary enforced at the protocol
level: any op outside the table below is refused by the sidecar.)

## Protocol

JSON-lines over stdio. One request per line, one response per line.

```
request:  {"id": <int>, "op": "<name>", "args": {...}}
response: {"id": <int>, "result": <anything>}   |   {"id": <int>, "error": "<message>"}
```

Non-JSON lines sent to the sidecar are ignored (banner/log noise). A
response with `"error"` rejects the TS-side promise with that message.

### Operations (the closed vocabulary — adding one is a design decision)

| Op | Args | Result |
|---|---|---|
| `health` | — | `{version, noLlmLoop: true}` |
| `open` | `cdpUrl?` | `{pageId}` |
| `navigate` | `pageId, url, waitUntil?, timeout?` | `{url}` |
| `evaluate` | `pageId, script, arg?` | script result |
| `waitForLoadState` | `pageId, state?, timeout?` | `null` |
| `waitForTimeout` | `pageId, ms?` | `null` |
| `screenshot` | `pageId, type?` | `{data: base64 png/jpeg}` |
| `frames` | `pageId` | `{frameIds: number[]}` (reserved) |
| `closePage` | `pageId` | `null` |
| `locator` | `pageId, selector` | `{locatorId}` |
| `locatorCount` | `locatorId` | `number` |
| `locatorFirst` | `locatorId` | `{locatorId}` |
| `locatorNth` | `locatorId, index` | `{locatorId}` |
| `locatorLocator` | `locatorId, selector` | `{locatorId}` |
| `locatorClick` | `locatorId, timeout?` | `null` |
| `locatorFill` | `locatorId, value` | `null` |
| `locatorPress` | `locatorId, key` | `null` |
| `locatorSelectOption` | `locatorId, value` | `null` |
| `locatorSetInputFiles` | `locatorId, files` | `null` |
| `locatorGetAttribute` | `locatorId, name` | `string \| null` |
| `locatorAllTextContents` | `locatorId` | `string[]` |
| `locatorEvaluate` | `locatorId, script, arg?` | script result |
| `locatorEvaluateAll` | `locatorId, script, arg?` | script result |
| `shutdown` | — | sidecar replies, then exits |

Fill verification (the PR-F DOM-readback ladder) stays on the TS side: the
driver exposes `locatorFill` + `evaluate`, and jobly's readback ladder in
`src/main/dom-readback.ts` re-reads the value and climbs the ladder exactly
as it does over the CDP driver. The sidecar is a dumb executor.

### Browser attach

- With `cdpUrl` (`open`/any op's args): the sidecar attaches to jobly's
  REAL Chrome via `connect_over_cdp` — the real-fingerprint design.
- Without: a Playwright-managed Chromium with a fresh profile. Dev/test
  fallback only. (Jobly normally spawns real Chrome itself and passes the
  debug endpoint.)

## Build (PyInstaller, Windows-first)

```
cd browser-use-sidecar
py -m venv .venv
.venv\Scripts\pip install -r requirements.txt pyinstaller==6.11.1
.venv\Scripts\python build-sidecar.py
```

Output: `../dist/browser-use-sidecar/browser-use-sidecar.exe` — the path
`sidecarPath()` in the TS driver probes. An env override
(`JOBBY_BROWSER_USE_SIDECAR`, or `JOBBY_BROWSER_USE_SIDECAR_CMD` +
`JOBBY_BROWSER_USE_SIDECAR_ARGS` for node/python dev runs) replaces it.

## Dev/test without the bundle

The TS driver runs a `.js` sidecar path with the current Node binary and a
`.py` path with `python` — that is how `tests/fixtures/mock-sidecar.js`
stands in for the real bundle in tests.
