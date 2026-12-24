# browser-use sidecar — jobly's browser-use driver backend.
#
# ┌──────────────────────────────────────────────────────────────────────────┐
# │ HARD CONSTRAINT (owner directive, immutable): this sidecar EXECUTES the  │
# │ closed-vocabulary ops jobly sends over stdio, verbatim. There is NO LLM  │
# │ loop, NO autonomous agent, NO model client in this file. Every action    │
# │ comes from jobly's deterministic engine. browser-use 1.0 removed its     │
# │ public no-LLM page API (BrowserSession et al. raise "removed"), so this  │
# │ sidecar uses Playwright directly — the same connect_over_cdp primitive   │
# │ browser-use itself wraps — with the closed vocabulary enforced at the    │
# │ protocol level: any op outside the table in README.md is refused.        │
# └──────────────────────────────────────────────────────────────────────────┘
#
# Protocol (JSON-lines on stdio, one request per line, one response per line):
#   request:  {"id": <int>, "op": "<name>", "args": {...}}
#   response: {"id": <int>, "result": ...} | {"id": <int>, "error": "<msg>"}
# See README.md for the full op table.

import asyncio
import base64
import json
import sys
import threading

from playwright.async_api import async_playwright

ALLOWED_OPS = frozenset({
    'health', 'open', 'navigate', 'evaluate', 'waitForLoadState',
    'waitForTimeout', 'screenshot', 'frames', 'closePage', 'locator',
    'locatorCount', 'locatorFirst', 'locatorNth', 'locatorLocator',
    'locatorClick', 'locatorFill', 'locatorPress', 'locatorPressSequentially',
    'locatorSelectOption',
    'locatorSetInputFiles', 'locatorGetAttribute', 'locatorAllTextContents',
    'locatorEvaluate', 'locatorEvaluateAll', 'shutdown',
})

VERSION = 'browser-use-sidecar 1.0.0 (no-llm)'


class Sidecar:
    def __init__(self):
        self.pw = None
        self.browser = None
        self.context = None
        self.pages = {}      # pageId -> (page, url)
        self.locators = {}   # locatorId -> Locator
        self.next_page = 0
        self.next_locator = 0

    async def ensure_browser(self, cdp_url=None):
        if self.context is not None:
            return
        if self.pw is None:
            self.pw = await async_playwright().start()
        if cdp_url:
            # Attach to jobly's REAL Chrome over CDP (the real-fingerprint design).
            self.browser = await self.pw.chromium.connect_over_cdp(cdp_url)
            self.context = self.browser.contexts[0] if self.browser.contexts else await self.browser.new_context(viewport=None)
        else:
            # shortcut: no cdpUrl → a Playwright-managed Chromium with a fresh
            # profile (no user-profile snapshot). Upgrade path: jobly spawns
            # real Chrome and passes the debug endpoint here (see README).
            self.browser = await self.pw.chromium.launch(args=['--disable-blink-features=AutomationControlled'])
            self.context = await self.browser.new_context(viewport=None)

    async def handle(self, op, args):
        if op not in ALLOWED_OPS:
            # Closed vocabulary: refuse anything outside the documented table.
            raise ValueError(f'unknown op: {op} (closed vocabulary — see README.md)')
        if op == 'health':
            return {'version': VERSION, 'noLlmLoop': True}
        if op == 'shutdown':
            return None  # caller exits

        await self.ensure_browser(args.get('cdpUrl'))

        if op == 'open':
            self.next_page += 1
            pid = self.next_page
            page = await self.context.new_page()
            self.pages[pid] = [page, 'about:blank']
            return {'pageId': pid}

        entry = self.pages.get(args.get('pageId'))
        if entry is None:
            raise ValueError(f'unknown or closed pageId: {args.get("pageId")}')
        page, state_url = entry

        if op == 'navigate':
            await page.goto(args['url'], wait_until=args.get('waitUntil') or 'domcontentloaded',
                            timeout=(args.get('timeout') or 45000))
            entry[1] = page.url
            return {'url': entry[1]}
        if op == 'evaluate':
            # JS evaluation — the same primitive scrapeFields/consent-wall/
            # readback use through DriverPage.evaluate. Script text comes from
            # jobly's deterministic engine; nothing here invents one.
            result = await page.evaluate(args['script'], args.get('arg'))
            entry[1] = page.url
            return result
        if op == 'waitForLoadState':
            await page.wait_for_load_state(args.get('state') or 'load', timeout=args.get('timeout'))
            return None
        if op == 'waitForTimeout':
            await asyncio.sleep((args.get('ms') or 0) / 1000.0)
            return None
        if op == 'screenshot':
            data = await page.screenshot(type=args.get('type') or 'png')
            return {'data': base64.b64encode(data).decode('ascii')}
        if op == 'frames':
            frame_ids = []
            for i, frame in enumerate(page.frames):
                if frame is not page.main_frame:
                    frame_ids.append(i)
            return {'frameIds': frame_ids}
        if op == 'closePage':
            await page.close()
            del self.pages[args.get('pageId')]
            return None

        if op == 'locator':
            self.next_locator += 1
            lid = self.next_locator
            self.locators[lid] = page.locator(args['selector'])
            return {'locatorId': lid}

        loc = self.locators.get(args.get('locatorId'))
        if loc is None:
            raise ValueError(f'unknown locatorId: {args.get("locatorId")}')

        if op == 'locatorCount':
            return await loc.count()
        if op == 'locatorFirst':
            return await self._derive(args, loc.first)
        if op == 'locatorNth':
            return await self._derive(args, lambda: loc.nth(args['index']))
        if op == 'locatorLocator':
            return await self._derive(args, lambda: loc.locator(args['selector']))
        if op == 'locatorClick':
            await loc.click(timeout=args.get('timeout'))
            return None
        if op == 'locatorFill':
            await loc.fill(args['value'])
            return None
        if op == 'locatorPressSequentially':
            # Per-character typing (owner directive, r17): human-class input.
            await loc.press_sequentially(args['value'], delay=args.get('delay') or 0)
            return None
        if op == 'locatorPress':
            await loc.press(args['key'])
            return None
        if op == 'locatorSelectOption':
            await loc.select_option(args['value'])
            return None
        if op == 'locatorSetInputFiles':
            await loc.set_input_files(args['files'])
            return None
        if op == 'locatorGetAttribute':
            return await loc.get_attribute(args['name'])
        if op == 'locatorAllTextContents':
            return await loc.all_text_contents()
        if op == 'locatorEvaluate':
            return await loc.evaluate(args['script'], args.get('arg'))
        if op == 'locatorEvaluateAll':
            return await loc.evaluate_all(args['script'], args.get('arg'))
        raise ValueError(f'unhandled op: {op}')

    async def _derive(self, args, make):
        self.next_locator += 1
        lid = self.next_locator
        self.locators[lid] = make()
        return {'locatorId': lid}

    async def shutdown(self):
        if self.browser is not None:
            try:
                await self.browser.close()
            except Exception:
                pass
        if self.pw is not None:
            try:
                await self.pw.stop()
            except Exception:
                pass


async def amain():
    sidecar = Sidecar()

    async def on_line(line):
        line = line.strip()
        if not line:
            return False
        try:
            msg = json.loads(line)
        except ValueError:
            return False  # banner/log noise on stdin — ignore
        rid = msg.get('id')
        op = msg.get('op')
        args = msg.get('args') or {}
        if op == 'shutdown':
            await send({'id': rid, 'result': None})
            return True
        try:
            result = await sidecar.handle(op, args)
            await send({'id': rid, 'result': result})
        except Exception as err:
            await send({'id': rid, 'error': str(err)})
        return False

    # Windows: asyncio's proactor loop cannot read stdin pipes
    # (WinError 6), so stdin is read synchronously here and each op is
    # dispatched onto the dedicated asyncio loop that owns Playwright.
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()

    try:
        stop = False
        while not stop:
            line = sys.stdin.readline()
            if not line:
                break  # stdin closed — jobly is gone; exit so we never orphan
            stop = asyncio.run_coroutine_threadsafe(on_line(line), loop).result()
    finally:
        asyncio.run_coroutine_threadsafe(sidecar.shutdown(), loop).result()
        loop.call_soon_threadsafe(loop.stop)


async def send(msg):
    out = json.dumps(msg, default=str)
    sys.stdout.write(out + '\n')
    sys.stdout.flush()


def main():
    try:
        asyncio.run(amain())
    except (KeyboardInterrupt, BrokenPipeError, EOFError):
        pass


if __name__ == '__main__':
    main()
