const {chromium} = require('playwright-core');
(async()=>{
  const browser = await chromium.connectOverCDP('http://127.0.0.1:61477');
  const ctx = browser.contexts()[0];
  const page = await ctx.newPage();
  await page.goto('https://careers-prismvisiongroup.icims.com/jobs/43146/cornea-and-external-disease/job?in_iframe=1', {waitUntil:'domcontentloaded', timeout:45000}).catch(e=>console.error('nav:',e.message));
  await page.waitForTimeout(6000);
  // click Apply inside iframe
  const clicked = await page.evaluate(`(()=>{
    const f=document.querySelector('#icims_content_iframe');
    if(!f) return 'no iframe';
    const d=f.contentDocument;
    const btn=[...d.querySelectorAll('a,button,input[type=submit]')].find(b=>/apply for this job online/i.test(b.textContent||b.value||''));
    if(!btn) return 'no apply btn';
    btn.click(); return 'clicked';
  })()`);
  console.log('step1:', clicked);
  await page.waitForTimeout(12000);
  const probe = await page.evaluate(`(()=>{
    const f=document.querySelector('#icims_content_iframe');
    if(!f) return {outer:'no iframe'};
    try{
      const d=f.contentDocument;
      return {innerForms:d.querySelectorAll('form').length, innerInputs:[...d.querySelectorAll('input,textarea,select')].filter(e=>e.type!=='hidden').length, url:d.location.href.slice(0,110)};
    }catch(e){ return {err:e.message}; }
  })()`);
  console.log(JSON.stringify(probe,null,1));
  await page.screenshot({path:'.electron-driver/screenshots/icims-after-apply.png'});
  await page.close();
  await browser.close();
})().catch(e=>{console.error('ERR', e.message);process.exit(1)});
