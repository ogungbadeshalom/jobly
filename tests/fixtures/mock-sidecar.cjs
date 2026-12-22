// Mock browser-use sidecar: speaks the JSON-lines protocol from
// browser-use-sidecar/README.md without a browser. Used by
// tests/browser-use-driver.test.ts to pin the TS driver's spawn/rpc/restart
// behavior. Node script — spawned with process.execPath.
const readline = require('node:readline');

const pages = new Map();
const locators = new Map();
let pageSeq = 0;
let locatorSeq = 0;

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  handle(msg).then(
    (result) => send({ id: msg.id, result }),
    (err) => send({ id: msg.id, error: String((err && err.message) || err) })
  );
});

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handle(msg) {
  const a = msg.args || {};
  const page = pages.get(a.pageId);
  const loc = locators.get(a.locatorId);
  switch (msg.op) {
    case 'health':
      return { version: 'mock-1.0.0', noLlmLoop: true };
    case 'open': {
      const pageId = ++pageSeq;
      pages.set(pageId, { url: 'about:blank', closed: false });
      return { pageId };
    }
    case 'navigate': {
      assertPage(page);
      if (String(a.url).includes('boom')) throw new Error('navigation failed: boom');
      page.url = a.url;
      return { url: page.url };
    }
    case 'evaluate': {
      assertPage(page);
      // A deterministic canned result so the rpc round-trip is observable.
      if (String(a.script).includes('BOOM')) throw new Error('evaluate failed: BOOM');
      return { script: a.script, arg: a.arg ?? null, url: page.url };
    }
    case 'waitForLoadState':
    case 'waitForTimeout':
      assertPage(page);
      return null;
    case 'screenshot':
      assertPage(page);
      return { data: Buffer.from('mock-png').toString('base64') };
    case 'frames':
      assertPage(page);
      return { frameIds: [] };
    case 'closePage':
      if (page) page.closed = true;
      return null;
    case 'locator': {
      assertPage(page);
      const locatorId = ++locatorSeq;
      locators.set(locatorId, { pageId: a.pageId, selector: a.selector });
      return { locatorId };
    }
    case 'locatorCount':
      assertLocator(loc);
      return loc.selector.includes('none') ? 0 : 1;
    case 'locatorFirst':
    case 'locatorNth':
    case 'locatorLocator': {
      assertLocator(loc);
      const locatorId = ++locatorSeq;
      locators.set(locatorId, { ...loc });
      return { locatorId };
    }
    case 'locatorClick':
      assertLocator(loc);
      if (loc.selector.includes('unclickable')) throw new Error('click failed: unclickable');
      return null;
    case 'locatorFill':
      assertLocator(loc);
      if (String(a.value).includes('BOOM')) throw new Error('fill failed: BOOM');
      return null;
    case 'locatorPress':
    case 'locatorSelectOption':
    case 'locatorSetInputFiles':
      assertLocator(loc);
      return null;
    case 'locatorGetAttribute':
      assertLocator(loc);
      return loc.selector.includes('noattr') ? null : 'mock-attr';
    case 'locatorAllTextContents':
      assertLocator(loc);
      return ['mock-text'];
    case 'locatorEvaluate':
      assertLocator(loc);
      return { selector: loc.selector, arg: a.arg ?? null };
    case 'locatorEvaluateAll':
      assertLocator(loc);
      return [{ selector: loc.selector }];
    case 'crash':
      process.exit(1);
      return null;
    case 'shutdown':
      process.exit(0);
      return null;
    default:
      throw new Error(`unknown op: ${msg.op}`);
  }
}

function assertPage(page) {
  if (!page || page.closed) throw new Error('unknown or closed pageId');
}
function assertLocator(loc) {
  if (!loc) throw new Error('unknown locatorId');
}
