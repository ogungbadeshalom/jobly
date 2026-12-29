import { readFileSync } from 'node:fs';
const f = process.argv[2];
const text = readFileSync(f, 'utf8');
const B64 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
function decodeStr(s) {
  const raw = [];
  let acc = 0, i = 0;
  for (let j = 0, v; ; ) {
    const ch = s.charAt(j++);
    if (!ch) break;
    v = B64.indexOf(ch);
    if (~v && (acc = i % 4 ? acc * 64 + v : v, i++ % 4)) raw.push(0xff & (acc >> ((-2 * i) & 6)));
  }
  let out = '';
  for (const b of raw) out += '%' + ('00' + b.toString(16)).slice(-2);
  try { return decodeURIComponent(out); } catch { return 'RAW:' + out; }
}
const arrFn = text.match(/function (_0x[0-9a-f]+)\(\)\{(?:var|const|let) _0x[0-9a-f]+=\[((?:'(?:[^'\\]|\\.)*')(?:,'(?:[^'\\]|\\.)*')*)\]/);
const arr = arrFn[2].split(/(?<='),'/).map(s => s.replace(/^'|'$/g, ''));
const dm = text.match(/function (_0x[0-9a-f]+)\(_0x[0-9a-f]+,_0x[0-9a-f]+\)\{_0x[0-9a-f]+=_0x[0-9a-f]+-(0x[0-9a-f]+);/);
const base = parseInt(dm[2], 16);
const target = parseInt(text.match(/\}\(_0x[0-9a-f]+,(0x[0-9a-f]+)\)\)/)[1], 16);
const exprM = text.match(/try\{(?:var|const) _0x[0-9a-f]+=([\s\S]{10,4000}?);if\(_0x[0-9a-f]+===/);
let expr = exprM[1];
let bal = 0; for (const ch of expr) { if (ch === '(') bal++; else if (ch === ')') bal--; }
while (bal < 0) { expr += ')'; bal++; }
const refs = [...new Set([...expr.matchAll(/_0x[0-9a-f]+\((0x[0-9a-f]+)\)/g)].map(m => m[1]))];
const rot = (a, r) => a.slice(r).concat(a.slice(0, r));
for (let r = 0; r < arr.length; r++) {
  const R = rot(arr, r);
  const vals = refs.map(hx => {
    const idx = parseInt(hx, 16) - base;
    const raw = idx >= 0 && idx < R.length ? R[idx] : '';
    return parseInt(decodeStr(raw));
  });
  if (vals.some(Number.isNaN)) continue;
  let sub = expr;
  for (let k = 0; k < refs.length; k++) sub = sub.replace(new RegExp('_0x[0-9a-f]+\\(' + refs[k] + '\\)', 'g'), JSON.stringify(decodeStr(R[parseInt(refs[k], 16) - base])));
  let val;
  try { val = Function('"use strict";return (' + sub + ')')(); } catch (e) { console.log('eval err r=' + r, e.message); continue; }
  console.log(`rot=${r} val=${val} target=${target} match=${val === target} vals=${vals.join(',')}`);
}
