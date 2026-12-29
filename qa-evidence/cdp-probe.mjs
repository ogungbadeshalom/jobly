// Read-only CDP diagnostic: inspect the Ashby application page's form state.
// Uses Node's built-in global WebSocket (Node >=22), browser-style API.
const port = process.argv[2] || '59163';
const list = JSON.parse(await (await fetch(`http://127.0.0.1:${port}/json/list`)).text());
const page = list.find((x) => x.type === 'page' && x.url.includes('jobs.ashbyhq.com') && !x.url.includes('recaptcha'));
if (!page) { console.log('NO_ASHBY_PAGE'); process.exit(0); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id;
  pending.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
});
await new Promise((r, rej) => { ws.addEventListener('open', r); ws.addEventListener('error', rej); });

const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  return r?.result?.value;
};

const info = await evalJs(`(() => {
  const inputs = Array.from(document.querySelectorAll('input,select,textarea,button'));
  return {
    url: location.href,
    title: document.title,
    inputCount: inputs.length,
    inputs: inputs.slice(0, 30).map(e => ({tag: e.tagName, type: e.type||'', name: e.name||'', placeholder: e.placeholder||'', aria: e.getAttribute('aria-label')||'', text: (e.innerText||'').trim().slice(0,30)})),
    bodySnippet: document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0,300) : 'NO BODY',
    hasForm: !!document.querySelector('form'),
  };
})()`);
console.log(JSON.stringify(info, null, 2));
ws.close();
process.exit(0);