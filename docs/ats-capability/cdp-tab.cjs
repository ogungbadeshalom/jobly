// eval in a NEW tab: open url, wait, eval expr
const {chromium} = require('playwright-core');
(async()=>{
  const browser = await chromium.connectOverCDP('http://127.0.0.1:61477');
  const ctx = browser.contexts()[0];
  const page = await ctx.newPage();
  await page.goto(process.argv[2], {waitUntil:'domcontentloaded', timeout:45000}).catch(e=>console.error('nav:',e.message));
  await page.waitForTimeout(Number(process.argv[4]||8000));
  const r = await page.evaluate(process.argv[3]);
  console.log(JSON.stringify(r,null,1));
  await page.close();
  await browser.close();
})().catch(e=>{console.error('ERR', e.message);process.exit(1)});
