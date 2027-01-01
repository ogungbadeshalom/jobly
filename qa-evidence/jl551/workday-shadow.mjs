/**
 * #551 Workday chain walk: Apply → Start-Your-Application modal (shadow DOM)
 * → Apply Manually → the wizard form. Proves where the modal lives and what
 * the form looks like once the guest path is taken.
 * Anatomy only — no fills, no submits.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const OUT = path.dirname(fileURLToPath(import.meta.url));
const URL =
  'https://salesforce.wd12.myworkdayjobs.com/External_Career_Site/job/California---San-Francisco/SMB-Account-Executive-Data-Foundations--Informatica---MuleSoft-_JR347125';
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe')
].find((p) => p && fs.existsSync(p));

/** Walk shadow roots; return hosts + any matches. */
function shadowWalk() {
  const hosts = [];
  const walk = (root, path0) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        const text = (el.textContent ?? '').trim().slice(0, 80);
        hosts.push({
          path: `${path0}>>${el.tagName.toLowerCase()}`,
          dataAuto: el.getAttribute?.('data-automation-id') ?? '',
          text
        });
        walk(el.shadowRoot, `${path0}>>${el.tagName.toLowerCase()}`);
      }
    }
  };
  walk(document, '');
  return { hostCount: hosts.length, hosts: hosts.slice(0, 80) };
}

/** Deep census of fillables piercing shadow roots. */
function deepCensus() {
  const FILLABLE =
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea, select';
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll(FILLABLE)) {
      all.push({
        tag: el.tagName,
        type: el.getAttribute('type') ?? '',
        dataAuto: el.getAttribute('data-automation-id') ?? '',
        id: (el.id ?? '').slice(0, 50),
        aria: (el.getAttribute('aria-label') ?? '').slice(0, 50),
        label: (el.labels?.[0]?.textContent ?? '').trim().slice(0, 50)
      });
    }
    for (const h of root.querySelectorAll('*')) if (h.shadowRoot) walk(h.shadowRoot);
  };
  walk(document);
  return { count: all.length, fields: all.slice(0, 40) };
}

/** Buttons visible in shadow or light, with text. */
function modalButtons() {
  const out = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('button, a, [role="button"]')) {
      const t = (el.textContent ?? '').trim();
      if (t) out.push({ tag: el.tagName, text: t.slice(0, 60), dataAuto: el.getAttribute('data-automation-id') ?? '' });
    }
    for (const h of root.querySelectorAll('*')) if (h.shadowRoot) walk(h.shadowRoot);
  };
  walk(document);
  return out;
}

const ud = path.join(os.tmpdir(), 'jl551-workday-shadow');
fs.mkdirSync(ud, { recursive: true });
const context = await chromium.launchPersistentContext(ud, {
  executablePath: CHROME,
  headless: false,
  args: ['--disable-blink-features=AutomationControlled', '--no-first-run']
});
const report = { stages: [] };
try {
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForTimeout(5_000);
  // dismiss consent
  await page.locator('[data-automation-id="legalNoticeAcceptButton"]').click({ timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(1_000);
  // click Apply via the production-found selector
  await page.locator('a[data-automation-id="adventureButton"], [data-automation-id="adventureButton"]').first().click({ timeout: 10_000 }).catch((e) => console.log('apply click failed:', String(e).slice(0, 80)));
  await page.waitForTimeout(4_000);
  const walk1 = await page.evaluate(`(${shadowWalk.toString()})(document)`);
  const btns1 = await page.evaluate(`(${modalButtons.toString()})(document)`);
  console.log('after Apply: shadow hosts =', walk1.hostCount);
  console.log('modal-ish buttons:', JSON.stringify(btns1.filter((b) => /apply|resume|last|start/i.test(b.text)).slice(0, 12), null, 0));
  report.stages.push({ stage: 'after-apply', hosts: walk1.hostCount, buttons: btns1.filter((b) => /apply|resume|last|start/i.test(b.text)) });
  await page.screenshot({ path: path.join(OUT, 'ws-after-apply.png'), fullPage: true });

  // click "Apply Manually" by its data-automation-id (light-DOM anchor)
  const clicked = await page
    .locator('[data-automation-id="applyManually"]')
    .first()
    .click({ timeout: 8_000 })
    .then(() => true)
    .catch((e) => { console.log('apply-manually click failed:', String(e).slice(0, 100)); return false; });
  console.log('Apply Manually clicked =', clicked);
  await page.waitForLoadState('domcontentloaded', { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(6_000);
  let census = { count: -1, fields: [] };
  try { census = await page.evaluate(`(${deepCensus.toString()})(document)`); } catch (e) { console.log('census race:', String(e).slice(0, 60)); }
  let walk2 = { hostCount: -1 };
  try { walk2 = await page.evaluate(`(${shadowWalk.toString()})(document)`); } catch { /* race */ }
  console.log('after Apply Manually: url =', page.url());
  console.log('deep fillables =', census.count);
  console.log('fields:', JSON.stringify((census.fields ?? []).slice(0, 12), null, 0));
  console.log('shadow hosts =', walk2.hostCount);
  report.stages.push({ stage: 'after-apply-manually', url: page.url(), deepFields: census.count, fields: (census.fields ?? []).slice(0, 12), hosts: walk2.hostCount });
  await page.screenshot({ path: path.join(OUT, 'ws-after-apply-manually.png'), fullPage: true }).catch(() => {});

  // wait longer — the wizard may mount slowly — census at +15/30/45/60s
  for (const wait of [9_000, 15_000, 15_000, 15_000]) {
    await page.waitForTimeout(wait);
    let c2 = { count: -1, fields: [] };
    try { c2 = await page.evaluate(`(${deepCensus.toString()})(document)`); } catch { /* race */ }
    const frames2 = page.frames().map((f) => f.url().slice(0, 110));
    console.log(`+${wait}ms: deep fillables = ${c2.count} frames = ${frames2.length} url = ${page.url().slice(0, 110)}`);
    report.stages.push({ stage: `wait-${wait}`, url: page.url(), deepFields: c2.count, fields: c2.fields.slice(0, 20), frames: frames2 });
    await page.screenshot({ path: path.join(OUT, `ws-after-${wait}.png`), fullPage: true }).catch(() => {});
    if (c2.count > 0) break;
  }
} finally {
  await context.close().catch(() => {});
}
fs.writeFileSync(path.join(OUT, 'workday-shadow.json'), JSON.stringify(report, null, 2));
console.log('wrote workday-shadow.json');
