// Direct CDP driver for QA v14 (pattern from v13). Usage:
//   node scratch/cdp.mjs <command> [args...]
// Commands:
//   connect                - list targets
//   eval <expr>            - evaluate JS in the page (renderer)
//   evalmain <expr>        - evaluate JS in the main process (not supported; placeholder)
//   screenshot <file>      - capture page screenshot
//   click <x> <y>          - mouse click at coords
//   clickref <nodeId-path> - not used; use eval to click DOM directly
//   type <text>            - dispatch key events (use eval for inputs)
//   wait <ms>              - sleep
// All DOM interaction can be done via `eval` (document.querySelector...click()).
import http from 'node:http';
import net from 'node:net';

const PORT = process.env.CDP_PORT || 9233;

function getJSON(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function getTarget() {
  const list = await getJSON('/json/list');
  const page = list.find(t => t.type === 'page' && !t.url.startsWith('devtools'));
  if (!page) throw new Error('no page target; targets: ' + list.map(t => t.type + ':' + t.url).join(', '));
  return page;
}

function connectWS(url) {
  // minimal WebSocket client
  return new Promise((resolve, reject) => {
    const key = Buffer.from(Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).toString('base64');
    const u = new URL(url);
    const sock = net.connect(Number(u.port), u.hostname, () => {
      sock.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let buf = Buffer.alloc(0);
    let handshaken = false;
    let id = 0;
    const pending = new Map();
    const events = [];
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshaken) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        handshaken = true;
        buf = buf.slice(idx + 4);
      }
      while (true) {
        if (buf.length < 2) break;
        const b0 = buf[0], b1 = buf[1];
        const len0 = b1 & 0x7f;
        let off = 2, len = len0;
        if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) break;
        const payload = buf.slice(off, off + len);
        buf = buf.slice(off + len);
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
          else if (msg.method) events.push(msg);
        } catch {}
      }
    });
    sock.on('error', reject);
    const api = {
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const mid = ++id;
          const payload = Buffer.from(JSON.stringify({ id: mid, method, params }));
          const mask = Buffer.from([Math.floor(Math.random()*256), Math.floor(Math.random()*256), Math.floor(Math.random()*256), Math.floor(Math.random()*256)]);
          let header;
          if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
          else if (payload.length < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2); }
          else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
          const masked = Buffer.concat([header, mask, payload.map((b, i) => b ^ mask[i % 4])]);
          pending.set(mid, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
          sock.write(masked);
          setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error('ws timeout ' + method)); } }, 30000);
        });
      },
      events,
      close() { sock.end(); },
    };
    // wait for handshake response
    const check = setInterval(() => {
      if (handshaken) { clearInterval(check); resolve(api); }
    }, 20);
    setTimeout(() => { clearInterval(check); if (!handshaken) reject(new Error('ws handshake timeout')); }, 10000);
  });
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === 'connect') {
    const list = await getJSON('/json/list');
    for (const t of list) console.log(`${t.type}  ${t.title}  ${t.url}`);
    return;
  }
  const target = await getTarget();
  const ws = await connectWS(target.webSocketDebuggerUrl);
  try {
    if (cmd === 'eval') {
      const expression = args.join(' ');
      const r = await ws.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      console.log(JSON.stringify(r.result && 'result' in r.result ? r.result.value ?? (r.result.description ?? null) : r, null, 1));
    } else if (cmd === 'screenshot') {
      const r = await ws.send('Page.captureScreenshot', { format: 'png' });
      const { writeFileSync } = await import('node:fs');
      writeFileSync(args[0] || 'scratch/shot.png', Buffer.from(r.data, 'base64'));
      console.log('saved ' + args[0]);
    } else if (cmd === 'wait') {
      await new Promise(r => setTimeout(r, Number(args[0]) || 1000));
      console.log('waited');
    } else if (cmd === 'clickat') {
      const [x, y] = args.map(Number);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await ws.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0 });
      }
      console.log(`clicked at ${x},${y}`);
    } else {
      console.log('unknown cmd ' + cmd);
    }
  } finally { ws.close(); }
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
