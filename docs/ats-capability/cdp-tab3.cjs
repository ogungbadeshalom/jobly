const {chromium} = require('playwright-core');
(async()=>{
  const browser = await chromium.connectOverCDP('http://127.0.0.1:61477');
  const ctx = browser.contexts()[0];
  const page = await ctx.newPage();
  await page.goto(process.argv[2], {waitUntil:'domcontentloaded', timeout:45000}).catch(e=>console.error('nav:',e.message));
  await page.waitForTimeout(2000);
  const clicked = await page.evaluate(`(async()=>{
    const accept=[...document.querySelectorAll('button')].find(b=>/accept/i.test(b.textContent));
    if(accept) accept.click();
    await new Promise(r=>setTimeout(r,2000));
    const btn=[...document.querySelectorAll('button,a,[role=button]')].find(b=>b.textContent.trim()==='Apply');
    if(btn) btn.click();
    await new Promise(r=>setTimeout(r,3000));
    const manual=document.querySelector('[data-automation-id=applyManually]') || [...document.querySelectorAll('button,a,[role=button]')].find(b=>/manually/i.test(b.textContent||b.getAttribute('aria-label')||''));
    if(manual){ manual.click(); return 'clicked manual'; }
    return 'no manual';
  })()`);
  console.log('step1:', clicked);
  await page.waitForTimeout(18000);
  console.log('url now:', page.url());
  const probe = await page.evaluate(`(()=>{
    const d=document;
    return {url:location.href.slice(0,140), forms:d.querySelectorAll('form').length, inputs:[...d.querySelectorAll('input,textarea,select')].length, dataUi:[...d.querySelectorAll('[data-automation-id]')].map(e=>e.getAttribute('data-automation-id')).filter(t=>/name|email|phone|address|text|input/i.test(t)).slice(0,30)};
  })()`);
  console.log(JSON.stringify(probe,null,1));
  await page.screenshot({path:'.electron-driver/screenshots/workday-apply-manual.png'});
  await page.close();
  await browser.close();
})().catch(e=>{console.error('ERR', e.message);process.exit(1)});
