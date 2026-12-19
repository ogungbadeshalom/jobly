// Load the built apply-agent modules and run scrapeFields+fillOne against the live tab via CDP
const {chromium} = require('playwright-core');
(async()=>{
  const browser = await chromium.connectOverCDP('http://127.0.0.1:61477');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find(p=>p.url().includes('applyManually'));
  if(!page){ console.log('no applyManually tab'); process.exit(1); }
  const scrapeFields = (await import('../out/main/index.js')).scrapeFields ?? null;
  // out/main is bundled; import from the built chunk instead:
  // Try direct: the functions are exported from apply-agent within the bundle? Bundled main may not export. Fall back to manual scrape mimicking form-extractor.
  const r = await page.evaluate(`(()=>{
    const d=document;
    const controls=[...d.querySelectorAll('input,textarea,select')].filter(e=>e.type!=='hidden'&&(e.offsetWidth||e.offsetHeight));
    return {count:controls.length, list:controls.map(e=>({tag:e.tagName.toLowerCase(),type:e.type,id:e.id,name:e.name,aria:e.getAttribute('aria-label'),label:(e.labels&&e.labels[0]?e.labels[0].innerText.slice(0,40):null)}))};
  })()`);
  console.log(JSON.stringify(r,null,1));
  await browser.close();
})().catch(e=>{console.error('ERR', e.message);process.exit(1)});
