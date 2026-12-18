const {chromium} = require('playwright-core');
(async()=>{
  const browser = await chromium.connectOverCDP('http://127.0.0.1:61477');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find(p=>p.url().includes(process.argv[2])) || ctx.pages()[0];
  await page.screenshot({path: process.argv[3], fullPage: false});
  console.log('saved', process.argv[3]);
  await browser.close();
})().catch(e=>{console.error('ERR', e.message);process.exit(1)});
