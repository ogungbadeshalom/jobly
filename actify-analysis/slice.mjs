// Extract a byte window around the first match of a pattern from a one-line file.
import { readFileSync, writeFileSync } from 'node:fs';
const [file, pattern, beforeS, afterS] = process.argv.slice(2);
const text = readFileSync(file, 'utf8');
const before = parseInt(beforeS || '200', 10), after = parseInt(afterS || '600', 10);
const re = new RegExp(pattern);
const m = re.exec(text);
if (!m) { console.error('no match'); process.exit(1); }
const start = Math.max(0, m.index - before);
const end = Math.min(text.length, m.index + m[0].length + after);
const out = text.slice(start, end);
// pretty-ish: add newlines after semicolons for readability
writeFileSync(process.argv[7] || 'slice-out.txt', out.replace(/;\s*/g, ';\n'));
console.log('wrote slice, offset', m.index);
