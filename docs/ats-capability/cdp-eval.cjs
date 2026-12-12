const http = require('http');
const url = process.argv[2];
const expr = process.argv[3];
function get(u){return new Promise((res,rej)=>{http.get(u,r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res(b))},rej)})}
function wsConnect(u){return new Promise((res,rej)=>{
  const key=Math.random().toString(36).slice(2);
  const net=require('net');
  const u2=new URL(u);
  const sock=net.connect(u2.port,'127.0.0.1',()=>{
    const guid='258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
    const k=Math.random().toString(36).slice(2)+''+Math.random().toString(36).slice(2);
    sock.write(`GET ${u2.pathname} HTTP/1.1\r\nHost: 127.0.0.1:${u2.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from(k).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  });
  let handshaken=false; let buf=Buffer.alloc(0); let frames=[];
  sock.on('data',d=>{
    if(!handshaken){ const s=d.toString(); const i=s.indexOf('\r\n\r\n'); if(i>=0){ handshaken=true; res({sock, frames}); } return; }
    frames.push(d);
  });
  sock.on('error',rej);
})} 
// fallback: use nock-free minimal client via 'http' upgrade — simpler: use playwrite? Just use raw socket websocket impl above too complex. Use the app's own playwright!
(async()=>{
  const {chromium} = require('playwright-core');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:61477');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find(p=>p.url().includes(url)) || ctx.pages()[0];
  const r = await page.evaluate(expr);
  console.log(JSON.stringify(r, null, 1));
  await browser.close();
})().catch(e=>{console.error('ERR', e.message);process.exit(1)});
