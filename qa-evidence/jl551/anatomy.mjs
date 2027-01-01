/**
 * Issue #551 slice 1 — LIVE CDP anatomy of the four ❌ platforms from r47.
 *
 * Question per platform: the Apply-hop fires — what page does it LAND on,
 * and why does no form render there? (interstitial? redirect? sign-in wall?
 * iframe? popup? shadow DOM?)
 *
 * Mirrors the production click path EXACTLY:
 * - candidate probe  = driver.findApplyCandidateOnPage's in-page evaluate
 * - consent wall     = apply-hop.findConsentDismissButton (self-contained)
 * - click ladder     = driver.clickApplyCandidate (locator → data-automation-id
 *                      → JS text click → href goto)
 * - readiness probe  = form-readiness.inPageProbe (main-frame, light DOM only)
 * plus a shadow-DOM and per-frame field census so the GAP between what
 * inPageProbe sees and what is actually present is visible per stage.
 *
 * Anatomy only: navigation clicks, NO field fills, NO submits.
 * Evidence: JSON dumps + full-page screenshots into this directory.
 *
 * Run: node qa-evidence/jl551/anatomy.mjs [platform ...]
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const OUT = path.dirname(fileURLToPath(import.meta.url));

const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].find((p) => p && fs.existsSync(p));

// r47's four ❌ rows (two exact from the seeded pool, two representative
// board roots for platforms whose r47 rows were sourced live that evening).
const PLATFORMS = {
  workday: {
    label: 'workday-salesforce-JR347125',
    urls: [
      'https://salesforce.wd12.myworkdayjobs.com/External_Career_Site/job/California---San-Francisco/SMB-Account-Executive-Data-Foundations--Informatica---MuleSoft-_JR347125'
    ],
    maxHops: 2
  },
  arbeitnow: {
    label: 'arbeitnow-hiltermann-qa-424050',
    urls: [
      'https://www.arbeitnow.nl/jobs/companies/hiltermann-lease-bv/qa-engineer-hoofddorp-424050'
    ],
    maxHops: 2
  },
  ashby: {
    label: 'ashby-tebi-posting',
    urls: ['https://jobs.ashbyhq.com/tebi/44666d09-157c-473c-b713-1d1b8ae7b0cb'],
    maxHops: 2
  },
  smartrecruiters: {
    label: 'smartrecruiters-standard-posting',
    urls: ['https://www.smartrecruiterscareers.com/job/lead-engineering-operations-manager-in-poland-jid-2038'],
    maxHops: 3
  }
};

/* ── self-contained in-page payloads (copied verbatim from production) ── */

/** apply-hop.findConsentDismissButton — consent-wall picker. */
function findConsentDismissButton(doc) {
  const texts = [
    /^(got it|ok|okay|i accept|accept|accept cookies|accept all|accept all cookies|accept and close|agree|allow|allow all|decline|reject|reject all)([!.])?$/i,
    /^manage consent$/i
  ];
  const bannerCls = /onetrust|cookie|consent|privacy-banner|gdpr/i;
  const els = Array.from(doc.querySelectorAll('button, a, [role="button"], [aria-label]'));
  for (const el of els) {
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    const cls = `${el.className ?? ''} ${el.id}`;
    const inBanner = typeof el.className === 'string' ? bannerCls.test(cls) : false;
    if (inBanner && (/^(close|x|accept)$/i.test(text) || /onetrust-close/i.test(cls))) {
      return el;
    }
    if (texts.some((re) => re.test(text) || re.test(aria))) return el;
  }
  return null;
}

/** driver.findApplyCandidateOnPage's in-page candidate probe. */
function findApplyCandidateInPage() {
  const sel = 'a, button, input[type="button"], input[type="submit"], [role="button"]';
  const els = Array.from(document.querySelectorAll(sel));
  const hrefRe = /(?:^|[\/?&=.#-])apply(?=[\/?&=#]|$)|applyurl/i;
  const textRe = /^apply\b|^apply now\b|^apply manually\b|^start your application\b/i;
  const ariaRe = /^apply\b/i;
  let hrefHit = null, textHit = null, attrHit = null;
  for (const el of els) {
    const tag = el.tagName;
    const role = el.getAttribute('role');
    const isRole = role === 'button' || role === 'link';
    const isInput = tag === 'INPUT' && ['button', 'submit'].includes((el.getAttribute('type') ?? '').toLowerCase());
    if (!isRole && tag !== 'A' && tag !== 'BUTTON' && !isInput) continue;
    const href = (el.getAttribute('href') ?? '').trim();
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    const isAttr =
      (/apply/i.test(el.getAttribute('data-automation-id') ?? '') ||
        /\bapply\b|apply[-_]?btn|btn[-_]?apply/i.test(`${el.id} ${typeof el.className === 'string' ? el.className : ''}`)) &&
      text.length < 60;
    if (!(hrefRe.test(href) || textRe.test(text) || isAttr || ariaRe.test(aria))) continue;
    const cssEsc = (v) => v.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
    const selector = el.id ? `#${cssEsc(el.id)}` : href ? `a[href="${href.replace(/"/g, '\\"')}"]` : `text="${text}"`;
    const c = { text, href, selector };
    if (href && hrefRe.test(href) && !hrefHit) hrefHit = c;
    else if ((textRe.test(text) || ariaRe.test(aria) || isAttr) && !textHit) textHit = c;
    else if (isAttr && !attrHit) attrHit = c;
  }
  if (hrefHit ?? textHit ?? attrHit) return hrefHit ?? textHit ?? attrHit;
  const outboundApply = Array.from(document.querySelectorAll('a')).find((a) => {
    const href = (a.getAttribute('href') ?? '').trim();
    const text = (a.textContent ?? '').trim();
    if (!href || !/^https?:\/\//i.test(href)) return false;
    if (!/apply|start your application|job\s+application|careers|workable|greenhouse|lever|bamboohr/i.test(href)) return false;
    return /^apply\b|apply now|start your application/i.test(text);
  });
  if (outboundApply) {
    const href = (outboundApply.getAttribute('href') ?? '').trim();
    const text = (outboundApply.textContent ?? '').trim();
    return { text: text || href, href, selector: `a[href="${href.replace(/"/g, '\\"')}"]` };
  }
  const jobLink = Array.from(document.querySelectorAll('a[href*="/jobs/"]')).find((a) => /\/jobs\/\d/i.test(a.getAttribute('href') ?? ''));
  if (jobLink) {
    const href = (jobLink.getAttribute('href') ?? '').trim();
    const text = (jobLink.textContent ?? '').trim();
    return { text: text || href, href, selector: `a[href="${href.replace(/"/g, '\\"')}"]` };
  }
  return null;
}

/** form-readiness.inPageProbe — the production readiness probe (light DOM, main frame). */
function inPageProbe() {
  const FILLABLE =
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea, select';
  const form = document.querySelector('form');
  const controls = form
    ? form.querySelectorAll(FILLABLE)
    : document.querySelectorAll(FILLABLE);
  return { form: !!form, fields: controls.length };
}

/** Shadow-piercing + per-frame census: what is ACTUALLY on the page. */
function deepFieldCensus() {
  const FILLABLE =
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select';
  const count = (root) => {
    let n = root.querySelectorAll(FILLABLE).length;
    for (const h of root.querySelectorAll('*')) if (h.shadowRoot) n += count(h.shadowRoot);
    return n;
  };
  const allControls = (root) => {
    const out = [...root.querySelectorAll(FILLABLE)];
    for (const h of root.querySelectorAll('*')) if (h.shadowRoot) out.push(...allControls(h.shadowRoot));
    return out;
  };
  const light = document.querySelectorAll('input, textarea, select').length;
  const census = { lightInputs: light, deepFillables: count(document), samples: [] };
  for (const el of allControls(document).slice(0, 25)) {
    census.samples.push({
      tag: el.tagName,
      type: el.getAttribute('type') ?? '',
      id: (el.id ?? '').slice(0, 60),
      name: (el.getAttribute('name') ?? '').slice(0, 60),
      dataAuto: (el.getAttribute('data-automation-id') ?? '').slice(0, 60),
      ariaLabel: (el.getAttribute('aria-label') ?? '').slice(0, 60),
      placeholder: (el.getAttribute('placeholder') ?? '').slice(0, 60),
      inShadow: !!el.getRootNode().host
    });
  }
  return census;
}

/** Visible control labels — interstitial anatomy (what IS on the page). */
function visibleControlsText() {
  const els = Array.from(document.querySelectorAll('a, button, [role="button"], h1, h2, [data-automation-id]'));
  return els
    .filter((el) => {
      const r = el.getBoundingClientRect?.();
      return r && r.width > 0 && r.height > 0;
    })
    .slice(0, 60)
    .map((el) => ({
      tag: el.tagName,
      text: (el.textContent ?? '').trim().slice(0, 70),
      dataAuto: el.getAttribute('data-automation-id') ?? '',
      href: (el.getAttribute('href') ?? '').slice(0, 100)
    }))
    .filter((c) => c.text || c.dataAuto || c.href);
}

/* ── driver ── */

async function dumpStage(stage, page, shotsDir, shotName) {
  const frames = page.frames().map((f) => ({ url: f.url(), name: f.name() }));
  let mainProbe = null, census = null, controls = [];
  try { mainProbe = await page.evaluate(`(${inPageProbe.toString()})(document)`); } catch (e) { mainProbe = { error: String(e).slice(0, 120) }; }
  try { census = await page.evaluate(`(${deepFieldCensus.toString()})(document)`); } catch (e) { census = { error: String(e).slice(0, 120) }; }
  try { controls = await page.evaluate(`(${visibleControlsText.toString()})(document)`); } catch { /* ignore */ }
  const shot = path.join(shotsDir, `${shotName}.png`);
  try { await page.screenshot({ path: shot, fullPage: true }); } catch { /* ignore */ }
  return { stage, url: page.url(), title: await page.title().catch(() => ''), frames, mainProbe, census, controls, shot: path.basename(shot) };
}

async function runPlatform(name, cfg) {
  const label = cfg.label;
  const ud = path.join(os.tmpdir(), `jl551-anatomy-${name}`);
  fs.mkdirSync(ud, { recursive: true });
  const shotsDir = path.join(OUT, `shots-${name}`);
  fs.mkdirSync(shotsDir, { recursive: true });
  const report = { platform: name, label, stages: [], popups: [] };
  console.log(`\n=== ${name}: ${label} ===`);
  const context = await chromium.launchPersistentContext(ud, {
    executablePath: CHROME,
    headless: false,
    args: ['--disable-blink-features=AutomationControlled', '--no-first-run']
  });
  const browser = context.browser();
  try {
    context.on('page', (popup) => {
      const rec = { at: new Date().toISOString(), url: popup.url() };
      report.popups.push(rec);
      console.log(`  POPUP -> ${popup.url()}`);
      popup.on('load', async () => {
        try {
          const d = await dumpStage('popup-load', popup, shotsDir, `${label}-popup`);
          report.stages.push(d);
          console.log(`  popup load: ${popup.url()} probe=${JSON.stringify(d.mainProbe)}`);
        } catch { /* popup closed fast */ }
      });
    });
    const page = context.pages()[0] ?? (await context.newPage());
    let url = cfg.urls[0];
    for (let hop = 0; hop <= cfg.maxHops; hop++) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => console.log(`  goto ${url} -> ${String(e).slice(0, 100)}`));
      await page.waitForTimeout(4_000);
      // consent wall, same as production
      try {
        await page.evaluate(`(${findConsentDismissButton.toString()})(document)`).then((hit) => { if (hit) (hit).click?.(); });
      } catch { /* no wall */ }
      await page.waitForTimeout(1_000);
      let cand = null;
      for (let probe = 0; probe < 10 && !cand; probe++) {
        try { cand = await page.evaluate(`(${findApplyCandidateInPage.toString()})(document)`); } catch { cand = null; }
        if (!cand) await page.waitForTimeout(1_500);
      }
      report.stages.push(await dumpStage(`hop${hop}-landing`, page, shotsDir, `${label}-hop${hop}-landing`));
      const p = report.stages[report.stages.length - 1];
      console.log(`  hop${hop} landing url=${p.url}`);
      console.log(`    probe(main)=${JSON.stringify(p.mainProbe)} census=${JSON.stringify({ light: p.census?.lightInputs, deep: p.census?.deepFillables, frames: p.frames.length })}`);
      console.log(`    candidate=${cand ? JSON.stringify(cand) : 'null'}`);
      if (!cand) {
        if (p.controls?.length) console.log(`    controls: ${JSON.stringify(p.controls.slice(0, 12))}`);
        break;
      }
      // clickApplyCandidate ladder
      let clicked = false;
      for (const scope of [page, ...page.frames()]) {
        if (!clicked && (cand.selector.startsWith('#') || cand.selector.startsWith('a['))) {
          try { await scope.locator(cand.selector).first().click({ timeout: 5_000 }); clicked = true; } catch { /* next */ }
        }
        if (!clicked) {
          try {
            const byData = scope.locator('[data-automation-id*="pply" i]').first();
            if ((await byData.count()) > 0) { await byData.click({ timeout: 5_000 }); clicked = true; }
          } catch { /* next */ }
        }
        if (!clicked) {
          try {
            clicked = await scope.evaluate(`((text) => {
              const needle = text.trim().toLowerCase();
              const el = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"]')).find((b) => {
                const t = (b.textContent ?? '').trim().toLowerCase();
                if (!needle || !t.includes(needle)) return false;
                const href = (b.getAttribute('href') ?? '').toLowerCase();
                return /apply|applyurl/i.test(t) || /apply|applyurl/i.test(href);
              });
              if (!el) return false;
              el.click();
              return true;
            })(${JSON.stringify(cand.text)})`);
          } catch { /* next */ }
        }
        if (clicked) break;
      }
      console.log(`  hop${hop} clicked "${cand.text}" clicked=${clicked}`);
      if (!clicked && cand.href && /\/apply\/?$|applyurl/i.test(cand.href)) {
        url = cand.href;
        console.log(`  hop${hop} falling back to href goto: ${url}`);
        continue;
      }
      await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(3_000);
      report.stages.push(await dumpStage(`hop${hop}-after-click`, page, shotsDir, `${label}-hop${hop}-after`));
      const ap = report.stages[report.stages.length - 1];
      console.log(`  hop${hop} after-click url=${ap.url} probe=${JSON.stringify(ap.mainProbe)} deep=${ap.census?.deepFillables} frames=${ap.frames.length}`);
      if (ap.popups !== undefined) console.log(`  popups so far: ${JSON.stringify(report.popups)}`);
      // continue-here on the landed page (the next hop navigates wherever the click took us)
      url = page.url();
      if (!url || url === 'about:blank') break;
    }
  } finally {
    await context.close().catch(() => {});
  }
  const jsonPath = path.join(OUT, `anatomy-${name}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  console.log(`  wrote ${jsonPath}`);
}

const only = process.argv.slice(2);
for (const [name, cfg] of Object.entries(PLATFORMS)) {
  if (only.length && !only.includes(name)) continue;
  await runPlatform(name, cfg);
}
console.log('\nDONE');
