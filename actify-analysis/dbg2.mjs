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
console.log('array len:', arr.length, 'arrFn name:', arrFn[1]);
const base = parseInt(text.match(/-\s*(0x[0-9a-f]+)\s*;/) ? '0' : '0', 16); // unused
const dm = text.match(/function (_0x[0-9a-f]+)\(_0x[0-9a-f]+,_0x[0-9a-f]+\)\{_0x[0-9a-f]+=_0x[0-9a-f]+-(0x[0-9a-f]+);/);
const baseV = parseInt(dm[2], 16);
const tail = text.match(/\}\(_0x[0-9a-f]+,(0x[0-9a-f]+)\)\)/);
const target = parseInt(tail[1], 16);
console.log('base:', baseV.toString(16), 'target:', target.toString(16));
const exprM = text.match(/try\{(?:var|const) _0x[0-9a-f]+=([\s\S]{10,4000}?);if\(_0x[0-9a-f]+===/);
let expr = exprM[1];
let bal = 0; for (const ch of expr) { if (ch === '(') bal++; else if (ch === ')') bal--; }
while (bal < 0) { expr += ')'; bal++; }
const refs = [...new Set([...expr.matchAll(/_0x[0-9a-f]+\((0x[0-9a-f]+)\)/g)].map(m => m[1]))];
console.log('expr refs:', refs.join(','));
console.log('decoded samples (no rotation):');
for (const hx of refs) {
  const idx = parseInt(hx, 16) - baseV;
  const rawS = idx >= 0 && idx < arr.length ? arr[idx] : undefined;
  console.log(`  ${hx} idx=${idx} raw=${rawS && rawS.slice(0, 30)} dec=${rawS ? JSON.stringify(decodeStr(rawS)) : 'OOB'} parseInt=${rawS ? parseInt(decodeStr(rawS)) : 'NaN'}`);
}
console.log('decode of first 5 raw elements:');
for (let k = 0; k < 5; k++) console.log(`  [${k}] ${arr[k].slice(0, 24)} -> ${JSON.stringify(decodeStr(arr[k]))}`);
