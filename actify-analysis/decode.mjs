// Static decoder for javascript-obfuscator string-array encoding.
// Usage: node decode.mjs <inDir> <outDir>
// Never executes the target code: only extracts string arrays, finds the
// rotation by brute-force checksum matching, and substitutes literals.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';

const IN = process.argv[2];
const OUT = process.argv[3];
if (!IN || !OUT) { console.error('usage: node decode.mjs <inDir> <outDir>'); process.exit(1); }

const B64 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';

// Faithful port of the obfuscator's base64+percent decoder.
// NOTE: the original uses two independent counters — j (charAt cursor) and
// i (base64 bit counter, incremented only on consumed chars).
function decodeStr(s) {
  const raw = [];
  let acc = 0, i = 0;
  for (let j = 0, v; ; ) {
    const ch = s.charAt(j++);
    if (!ch) break;
    v = B64.indexOf(ch);
    if (~v && (acc = i % 4 ? acc * 64 + v : v, i++ % 4)) {
      raw.push(0xff & (acc >> ((-2 * i) & 6)));
    }
  }
  let out = '';
  for (const b of raw) out += '%' + ('00' + b.toString(16)).slice(-2);
  try { return decodeURIComponent(out); } catch { return out; }
}

// Unescape a JS single-quoted literal body into a raw string.
function unescapeLiteral(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\') {
      const n = body[++i];
      if (n === 'x') { out += String.fromCharCode(parseInt(body.slice(i + 1, i + 3), 16)); i += 2; }
      else if (n === 'u') { out += String.fromCharCode(parseInt(body.slice(i + 1, i + 5), 16)); i += 4; }
      else if (n === 'n') out += '\n';
      else if (n === 't') out += '\t';
      else if (n === 'r') out += '\r';
      else out += n;
    } else out += c;
  }
  return out;
}

const rot = (arr, r) => arr.slice(r).concat(arr.slice(0, r));

function decodeFile(text, label) {
  // 1. array function
  const arrFn = text.match(/function (_0x[0-9a-f]+)\(\)\{(?:var|const|let) _0x[0-9a-f]+=\[((?:'(?:[^'\\]|\\.)*')(?:,'(?:[^'\\]|\\.)*')*)\]/);
  if (!arrFn) return { text, note: 'no-array-fn' };
  const arrName = arrFn[1];
  const arr = arrFn[2].split(/(?<='),'/).map(s => unescapeLiteral(s.replace(/^'|'$/g, '')));

  // 2. decoder function
  const decFn = text.match(new RegExp('function (_0x[0-9a-f]+)\\(_0x[0-9a-f]+,_0x[0-9a-f]+\\)\\{_0x[0-9a-f]+=_0x[0-9a-f]+-(0x[0-9a-f]+);(?:var|const|let) _0x[0-9a-f]+=' + arrName + '\\(\\)'));
  if (!decFn) return { text, note: 'no-decoder-fn' };
  const decName = decFn[1];
  const base = parseInt(decFn[2], 16);

  // 3. rotation checksum: IIFE call tail  }(arrName,0xTARGET));
  const tail = text.match(new RegExp('\\}\\(' + arrName + ',(0x[0-9a-f]+)\\)\\)'));
  if (!tail) return { text, note: 'no-rotation-tail' };
  const target = parseInt(tail[1], 16);

  // grab the checksum expression: from 'try{const _0xX=' to ';if('
  const exprM = text.match(/try\{(?:var|const) _0x[0-9a-f]+=([\s\S]{10,4000}?);if\(_0x[0-9a-f]+===/);
  if (!exprM) return { text, note: 'no-checksum-expr' };
  let expr = exprM[1];
  // restore paren balance in case the capture cut mid-expression
  let bal = 0;
  for (const ch of expr) { if (ch === '(') bal++; else if (ch === ')') bal--; }
  while (bal < 0) { expr += ')'; bal++; }

  // collect hex indices referenced in the checksum expr
  const idxRefs = [...new Set([...expr.matchAll(/_0x[0-9a-f]+\((0x[0-9a-f]+)\)/g)].map(m => m[1]))];

  let foundRot = -1;
  for (let r = 0; r < arr.length && foundRot === -1; r++) {
    const rotated = rot(arr, r);
    const lookup = (hex) => {
      const idx = parseInt(hex, 16) - base;
      const raw = (idx >= 0 && idx < rotated.length) ? rotated[idx] : '';
      return decodeStr(raw);
    };
    let sub = expr;
    for (const hex of idxRefs) {
      sub = sub.replace(new RegExp('_0x[0-9a-f]+\\(' + hex + '\\)', 'g'), JSON.stringify(lookup(hex)));
    }
    let val;
    try { val = Function('"use strict";return (' + sub + ')')(); } catch { continue; }
    if (val === target) foundRot = r;
  }
  if (foundRot === -1) return { text, note: 'rotation-not-found', target };
  const rotated = rot(arr, foundRot);
  const lookup = (hex) => {
    const idx = parseInt(hex, 16) - base;
    return (idx >= 0 && idx < rotated.length) ? decodeStr(rotated[idx]) : '';
  };

  // 4. alias closure: names assigned from the decoder (directly or transitively)
  const aliases = new Set([decName]);
  let grew = true;
  const assignRe = /(?:var|const|let)\s+(_0x[0-9a-f]+)\s*=\s*(_0x[0-9a-f]+)\b/g;
  const assigns = [...text.matchAll(assignRe)].map(m => [m[1], m[2]]);
  while (grew) {
    grew = false;
    for (const [dst, src] of assigns) {
      if (!aliases.has(dst) && aliases.has(src)) { aliases.add(dst); grew = true; }
    }
  }

  // 5. substitute every alias(0xHEX) call with the decoded literal
  const callRe = new RegExp('\\b(' + [...aliases].join('|') + ')\\((0x[0-9a-f]+)\\)', 'g');
  const out = text.replace(callRe, (m, name, hex) => {
    const d = lookup(hex);
    return JSON.stringify(d);
  });
  return { text: out, note: 'decoded', rotation: foundRot, aliases: aliases.size, strings: arr.length };
}

function walk(dir) {
  const entries = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) entries.push(...walk(p));
    else if (e.endsWith('.js')) entries.push(p);
  }
  return entries;
}

const files = walk(IN);
let ok = 0, failed = [];
for (const f of files) {
  const rel = f.slice(IN.length).replace(/^[\\/]/, '');
  const text = readFileSync(f, 'utf8');
  let res;
  try { res = decodeFile(text, rel); } catch (e) { res = { text, note: 'throw: ' + e.message }; }
  const outPath = join(OUT, rel);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, res.text);
  if (res.note === 'decoded') { ok++; console.log(`OK   ${rel} rot=${res.rotation} aliases=${res.aliases} strings=${res.strings}`); }
  else failed.push(`${rel}: ${res.note}`);
}
console.log(`decoded ${ok}/${files.length}`);
for (const f of failed) console.log('FAIL ' + f);
