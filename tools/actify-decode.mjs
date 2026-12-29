#!/usr/bin/env node
// Actify string-table decoder (issue #511).
// Decodes javascript-obfuscator string arrays STATICALLY — pure text transform.
// NEVER evaluates the target code: extracts the array literal, re-implements the
// base64/rc4 decoders and the rotation checksum, and inlines plaintext strings.
//
// Usage: node tools/actify-decode.mjs <input-file-or-dir> <output-dir>
// Output: <outdir>/<name>.decoded.js  (call sites replaced with plaintext strings)
//         <outdir>/<name>.strings.txt (one string per line, tab-prefixed index)
//         <outdir>/_report.txt        (per-file status)

import fs from 'node:fs';
import path from 'node:path';

const [, , inputArg, outputArg] = process.argv;
if (!inputArg || !outputArg) {
  console.error('usage: node tools/actify-decode.mjs <input-file-or-dir> <output-dir>');
  process.exit(1);
}

const outDir = path.resolve(outputArg);
fs.mkdirSync(outDir, { recursive: true });

// ---------- string-literal-aware scanning ----------

// Unescape a JS string body (already stripped of its quotes).
function unescapeJs(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\') { out += ch; continue; }
    const nxt = body[++i];
    switch (nxt) {
      case 'n': out += '\n'; break;
      case 't': out += '\t'; break;
      case 'r': out += '\r'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '0': out += '\0'; break;
      case 'x': out += String.fromCharCode(parseInt(body.slice(i + 1, i + 3), 16)); i += 2; break;
      case 'u': {
        if (body[i + 1] === '{') {
          const end = body.indexOf('}', i + 2);
          out += String.fromCodePoint(parseInt(body.slice(i + 2, end), 16));
          i = end;
        } else {
          out += String.fromCharCode(parseInt(body.slice(i + 1, i + 5), 16));
          i += 4;
        }
        break;
      }
      default: out += nxt ?? '';
    }
  }
  return out;
}

// Scan a JS single/double-quoted string starting at `start` (index of the quote).
// Returns { value, end } (end = index after closing quote) or null.
function scanString(text, start) {
  const quote = text[start];
  let i = start + 1;
  let value = '';
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      // keep raw escape; unescape later in bulk
      let j = i + 1;
      if (text[j] === 'x') j += 3;
      else if (text[j] === 'u') j += (text[j + 1] === '{') ? bodyBraceEnd(text, j + 2) - j + 1 : 5;
      else j += 1;
      value += text.slice(i, j);
      i = j;
      continue;
    }
    if (ch === quote) return { value, end: i + 1 };
    value += ch;
    i++;
  }
  return null;
}
function bodyBraceEnd(text, i) {
  while (i < text.length && text[i] !== '}') i++;
  return i;
}

// Extract the array literal assigned right after `fromIdx` (expects `=[`).
// Returns array of decoded element strings, or null.
function scanArrayLiteral(text, fromIdx) {
  const lb = text.indexOf('=[', fromIdx);
  if (lb === -1) return null;
  let i = lb + 2;
  const elems = [];
  while (i < text.length) {
    // skip whitespace
    while (i < text.length && /\s/.test(text[i])) i++;
    const ch = text[i];
    if (ch === ']' ) return { elems, end: i + 1 };
    if (ch === ',' ) { i++; continue; }
    if (ch === "'" || ch === '"') {
      const s = scanString(text, i);
      if (!s) return null;
      elems.push(unescapeJs(s.value));
      i = s.end;
      continue;
    }
    return null; // non-string element -> not the shape we handle
  }
  return null;
}

// ---------- decoders (re-implemented, never evaluated) ----------

function b64Utf8Decode(input) {
  // javascript-obfuscator custom base64: alphabet is abc..XYZ0123456789+/=
  // (lowercase FIRST — case-swapped vs standard), then percent-escape each
  // byte and decodeURIComponent => UTF-8 aware. Swap case to standard, decode.
  let swapped = '';
  for (const ch of input) {
    if (ch >= 'a' && ch <= 'z') swapped += ch.toUpperCase();
    else if (ch >= 'A' && ch <= 'Z') swapped += ch.toLowerCase();
    else swapped += ch;
  }
  return Buffer.from(swapped, 'base64').toString('utf8');
}

function rc4Decrypt(key, data) {
  // javascript-obfuscator rc4 string decoder
  let s = [];
  let j = 0, x, res = '';
  const str = data;
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key.charCodeAt(i % key.length)) % 256;
    x = s[i]; s[i] = s[j]; s[j] = x;
  }
  let i = 0; j = 0;
  for (let k = 0; k < str.length; k++) {
    i = (i + 1) % 256;
    j = (j + s[i]) % 256;
    x = s[i]; s[i] = s[j]; s[j] = x;
    res += String.fromCharCode(str.charCodeAt(k) ^ s[(s[i] + s[j]) % 256]);
  }
  return res;
}

// parseInt with JS semantics (base 10, NaN when no digits)
function jsParseInt(str) {
  const m = /^\s*[+-]?[0-9]+/.exec(str);
  return m ? parseInt(m[0], 10) : NaN;
}

// ---------- rotation expression parser ----------

function tokenizeExpr(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === 'p' && src.startsWith('parseInt', i)) { toks.push({ t: 'pi' }); i += 8; continue; }
    if (ch === '(') { toks.push({ t: '(' }); i++; continue; }
    if (ch === ')') { toks.push({ t: ')' }); i++; continue; }
    if (ch === '+') { toks.push({ t: '+' }); i++; continue; }
    if (ch === '-') { toks.push({ t: '-' }); i++; continue; }
    if (ch === '*') { toks.push({ t: '*' }); i++; continue; }
    if (ch === '/') { toks.push({ t: '/' }); i++; continue; }
    if (ch === '0') {
      const m = /^0x[0-9a-fA-F]+/.exec(src.slice(i));
      if (m) { toks.push({ t: 'num', v: parseInt(m[0].slice(2), 16) }); i += m[0].length; continue; }
    }
    if (/[0-9]/.test(ch)) {
      const m = /^[0-9]+/.exec(src.slice(i));
      toks.push({ t: 'num', v: parseInt(m[0], 10) }); i += m[0].length; continue;
    }
    if (ch === '_') {
      const m = /^_0x[0-9a-fA-F]+/.exec(src.slice(i));
      if (m) { toks.push({ t: 'ident', name: m[0] }); i += m[0].length; continue; }
    }
    return null; // unknown token -> give up on this expression
  }
  return toks;
}

// Recursive-descent evaluator. `lookup(hexIdx)` returns the decoded string at
// raw call index hexIdx for the CURRENT rotation.
function makeEvaluator(tokens, lookup) {
  let pos = 0;
  const peek = () => tokens[pos];
  function primary() {
    const tk = peek();
    if (!tk) return NaN;
    if (tk.t === 'pi') { // parseInt ( _0xALIAS ( 0xIDX ) )
      pos++;
      if (!peek() || peek().t !== '(') return NaN;
      pos++;
      const idt = peek();
      if (!idt || idt.t !== 'ident') return NaN;
      pos++;
      if (!peek() || peek().t !== '(') return NaN;
      pos++;
      const num = peek();
      if (!num || num.t !== 'num') return NaN;
      pos++;
      if (!peek() || peek().t !== ')') return NaN;
      pos++;
      if (!peek() || peek().t !== ')') return NaN;
      pos++;
      return jsParseInt(lookup(num.v));
    }
    if (tk.t === '(') {
      pos++;
      const v = expr();
      if (peek() && peek().t === ')') pos++;
      return v;
    }
    if (tk.t === 'num') { pos++; return tk.v; }
    if (tk.t === '-') { pos++; return -primary(); }
    if (tk.t === '+') { pos++; return primary(); }
    return NaN;
  }
  function factor() {
    let v = primary();
    while (peek() && (peek().t === '*' || peek().t === '/')) {
      const op = tokens[pos++].t;
      const rhs = primary();
      v = op === '*' ? v * rhs : v / rhs;
    }
    return v;
  }
  function expr() {
    let v = factor();
    while (peek() && (peek().t === '+' || peek().t === '-')) {
      const op = tokens[pos++].t;
      const rhs = factor();
      v = op === '+' ? v + rhs : v - rhs;
    }
    return v;
  }
  return () => { pos = 0; return expr(); };
}

// ---------- per-file tuple extraction ----------

function findArrayFnNames(text) {
  const names = new Set();
  const re = /function (_0x[0-9a-fA-F]{4,6})\(\)\{/g;
  let m;
  while ((m = re.exec(text))) {
    // array fns are self-reassigning: NAME=function(){return ...} and reference an array literal
    const after = text.slice(m.index, m.index + 4000);
    if (after.includes('=[') ) names.add(m[1]);
  }
  return names;
}

function findTuples(text) {
  // decoder: function _0xD(_0xA,_0xB){_0xA=_0xA-0xOFF; ... _0xARR()...
  const tuples = [];
  const reDec = /function (_0x[0-9a-fA-F]{4,6})\(_0x[0-9a-fA-F]{4,6}(?:,_0x[0-9a-fA-F]{4,6})?\)\{_0x[0-9a-fA-F]{4,6}=_0x[0-9a-fA-F]{4,6}-(0x[0-9a-fA-F]+);/g;
  let m;
  const arrayNames = findArrayFnNames(text);
  while ((m = reDec.exec(text))) {
    const body = text.slice(m.index, m.index + 3000);
    let arrayFn = null;
    for (const name of arrayNames) if (body.includes(name + '()')) { arrayFn = name; break; }
    if (!arrayFn) continue;
    const encoding = body.includes('0x100') ? 'rc4' : (body.includes('+/=') ? 'base64' : 'plain');
    tuples.push({ decoder: m[1], offset: parseInt(m[2].slice(2), 16), arrayFn, encoding, index: m.index });
  }
  return tuples;
}

// Find the rotation IIFEs for an array fn by locating their tails
// `}(_0xARR,0xT));` and scanning backward over the function BODY's braces to
// its opening `{`, then verifying `(function` precedes the param list.
function findRotations(text, arrayFn) {
  const rotations = [];
  const tailRe = new RegExp('\\}\\(' + arrayFn + ',(0x[0-9a-fA-F]+)\\)\\);', 'g');
  let m;
  while ((m = tailRe.exec(text))) {
    const closeIdx = m.index; // index of the body's closing '}'
    const target = parseInt(m[1].slice(2), 16);
    // backward brace scan, skipping string literals
    let depth = 1;
    let i = closeIdx - 1;
    let openIdx = -1;
    while (i >= 0) {
      const ch = text[i];
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        i--;
        while (i >= 0) {
          if (text[i] === '\\') { i -= 2; continue; }
          if (text[i] === quote) break;
          i--;
        }
        i--;
        continue;
      }
      if (ch === '}') depth++;
      else if (ch === '{') {
        depth--;
        if (depth === 0) { openIdx = i; break; }
      }
      i--;
    }
    if (openIdx === -1) continue;
    // expect `)` right before the `{`, then its matching `(`, then `(function`
    let j = openIdx - 1;
    if (text[j] !== ')') continue;
    // skip balanced param list backward
    let pdepth = 0;
    while (j >= 0) {
      const ch = text[j];
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        j--;
        while (j >= 0) {
          if (text[j] === '\\') { j -= 2; continue; }
          if (text[j] === quote) break;
          j--;
        }
        j--;
        continue;
      }
      if (ch === ')') pdepth++;
      else if (ch === '(') {
        pdepth--;
        if (pdepth === 0) break;
      }
      j--;
    }
    if (j < 0 || !text.startsWith('(function', j - 9 < 0 ? 0 : j - 9)) continue;
    if (text.slice(j - 9, j) !== '(function') continue;
    const body = text.slice(openIdx + 1, closeIdx);
    const em = /try\{const (_0x[0-9a-fA-F]+)=([^;]+);if\(\1===_0x[0-9a-fA-F]+\)/.exec(body);
    if (!em) continue;
    rotations.push({ exprSrc: em[2], target });
  }
  return rotations;
}

// ---------- main decode of one tuple ----------

function decodeTuple(text, tuple) {
  // 1) locate array function definition and its literal
  const fnIdx = text.indexOf('function ' + tuple.arrayFn + '(){');
  if (fnIdx === -1) throw new Error('array fn body not found');
  const arr = scanArrayLiteral(text, fnIdx);
  if (!arr) throw new Error('array literal scan failed');
  const n = arr.elems.length;
  if (n === 0) throw new Error('empty array');

  // 2) apply encodings (per element value) — rotation only reorders
  const decodeValue = (v, key) => {
    if (tuple.encoding === 'base64') return b64Utf8Decode(v);
    if (tuple.encoding === 'rc4') return key ? rc4Decrypt(key, b64Utf8Decode(v)) : null;
    return v;
  };

  // 3) simulate rotations from the IIFE(s)
  const rotations = findRotations(text, tuple.arrayFn);
  let working = arr.elems.slice();
  if (rotations.length) {
    for (const rot of rotations) {
      const toks = tokenizeExpr(rot.exprSrc);
      if (!toks) throw new Error('rotation expression tokenize failed');
      let matched = false;
      const dbg = process.env.ACTIFY_DEBUG_ROTATION;
      for (let r = 0; r < n; r++) {
        const lookup = (numVal) => {
          const raw = working[numVal - tuple.offset];
          return decodeValue(raw) ?? '';
        };
        const evalExpr = makeEvaluator(toks, lookup);
        const val = evalExpr();
        if (dbg) console.error(`  rot r=${r} val=${val} target=${rot.target}`);
        if (val === rot.target) { matched = true; break; }
        working.push(working.shift());
      }
      if (!matched) throw new Error('rotation checksum never matched');
    }
  } else {
    // no rotation IIFE found: verify by self-consistency only; try to detect
    // rotation count by printable-ratio of decoded values (rotation-independent
    // for base64, so this only matters for plain/rc4 — accept r=0).
  }

  // 4) final table: raw call index -> decoded string
  const table = new Map(); // rawIdx -> decoded string (for plain/base64)
  const rawTable = new Map(); // rawIdx -> raw element (for rc4 per-callsite)
  for (let i = 0; i < n; i++) {
    const rawIdx = i + tuple.offset;
    rawTable.set(rawIdx, working[i]);
    if (tuple.encoding !== 'rc4') table.set(rawIdx, decodeValue(working[i]));
  }
  return { table, rawTable, encoding: tuple.encoding, count: n };
}

// ---------- call-site replacement ----------

function buildAliasMap(text, decoderNames) {
  const alias = new Map(); // name -> name (points toward decoder eventually)
  const re = /(?:const |var |let |[,;(])\s*(_0x[0-9a-fA-F]{4,6})\s*=\s*(_0x[0-9a-fA-F]{4,6})\b(?!\()/g;
  let m;
  while ((m = re.exec(text))) alias.set(m[1], m[2]);
  // transitive closure toward decoders
  const resolved = new Map();
  function resolve(name, depth = 0) {
    if (resolved.has(name)) return resolved.get(name);
    if (decoderNames.has(name)) return name;
    if (depth > 8 || !alias.has(name)) return null;
    const r = resolve(alias.get(name), depth + 1);
    if (r) resolved.set(name, r);
    return r;
  }
  for (const name of alias.keys()) resolve(name);
  return resolved; // alias -> decoder
}

function replaceCalls(text, tupleInfos) {
  // tupleInfos: Map decoderName -> { table, rawTable, encoding }
  // build alias -> decoder
  const aliasToDecoder = new Map();
  for (const [aliasName, dec] of buildAliasMap(text, new Set(tupleInfos.keys()))) {
    if (tupleInfos.has(dec)) aliasToDecoder.set(aliasName, dec);
  }
  for (const dec of tupleInfos.keys()) aliasToDecoder.set(dec, dec);

  const aliases = [...aliasToDecoder.keys()];
  if (!aliases.length) return { text, replaced: 0, unresolved: 0 };

  const esc = aliases.sort((a, b) => b.length - a.length).map((a) => a.replace(/\$/g, '\\$')).join('|');
  const callRe = new RegExp('(' + esc + ')\\((0x[0-9a-fA-F]+)(?:,((?:\'(?:[^\'\\\\]|\\\\.)*\'|"(?:[^"\\\\]|\\\\.)*"))?)?\\)', 'g');

  let replaced = 0, unresolved = 0;
  const out = text.replace(callRe, (full, aliasName, hexIdx, keyLit) => {
    const dec = aliasToDecoder.get(aliasName);
    const info = tupleInfos.get(dec);
    const rawIdx = parseInt(hexIdx.slice(2), 16);
    let str = null;
    if (info.encoding === 'rc4') {
      const raw = info.rawTable.get(rawIdx);
      const key = keyLit ? unescapeJs(keyLit.slice(1, -1)) : null;
      if (raw != null && key) str = rc4Decrypt(key, b64Utf8Decode(raw));
    } else {
      str = info.table.get(rawIdx);
    }
    if (str == null) { unresolved++; return full; }
    replaced++;
    return JSON.stringify(str);
  });
  return { text: out, replaced, unresolved };
}

// ---------- per-file driver ----------

function decodeFile(inPath, outPathJs, outPathStrings) {
  const text = fs.readFileSync(inPath, 'utf8');
  const tuples = findTuples(text);
  if (!tuples.length) return { status: 'plain', tuples: 0 };

  const tupleInfos = new Map();
  const details = [];
  for (const t of tuples) {
    try {
      const info = decodeTuple(text, t);
      tupleInfos.set(t.decoder, info);
      details.push(`${t.decoder}(arr=${t.arrayFn},off=0x${t.offset.toString(16)},enc=${t.encoding},n=${info.count})`);
    } catch (e) {
      details.push(`${t.decoder}(arr=${t.arrayFn},off=0x${t.offset.toString(16)},enc=${t.encoding}) FAILED: ${e.message}`);
    }
  }
  if (!tupleInfos.size) return { status: 'failed', tuples: tuples.length, details };

  const { text: decoded, replaced, unresolved } = replaceCalls(text, tupleInfos);
  fs.writeFileSync(outPathJs, decoded);

  // strings dump: all decoded strings from all tables, tab-prefixed
  const seen = new Set();
  const lines = [];
  for (const [, info] of tupleInfos) {
    for (const [idx, s] of info.table) {
      if (seen.has(s)) continue;
      seen.add(s);
      lines.push(`0x${idx.toString(16)}\t${s}`);
    }
  }
  fs.writeFileSync(outPathStrings, lines.join('\n'));
  return { status: 'ok', tuples: tupleInfos.size, replaced, unresolved, details };
}

// ---------- run ----------

const stat = fs.statSync(inputArg);
const files = [];
if (stat.isDirectory()) {
  for (const ent of fs.readdirSync(inputArg, { withFileTypes: true })) {
    if (ent.isFile() && ent.name.endsWith('.js')) files.push(path.join(inputArg, ent.name));
  }
} else {
  files.push(path.resolve(inputArg));
}

const report = [];
for (const f of files) {
  const base = path.basename(f).replace(/\.js$/, '');
  const outJs = path.join(outDir, base + '.decoded.js');
  const outStr = path.join(outDir, base + '.strings.txt');
  let res;
  try {
    res = decodeFile(f, outJs, outStr);
  } catch (e) {
    res = { status: 'error', details: [e.message] };
  }
  const line = `${path.basename(f)}: ${res.status}` + (res.details ? ` | ${res.details.join(' | ')}` : '') +
    (res.status === 'ok' ? ` | replaced=${res.replaced} unresolved=${res.unresolved}` : '');
  report.push(line);
  console.log(line);
}
fs.writeFileSync(path.join(outDir, '_report.txt'), report.join('\n') + '\n');
