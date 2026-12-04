// Minimal hand-rolled PDF: one page of text lines.
const fs = require('fs');
const lines = [
  ['Shalom Ogungbade', 18],
  ['Software Engineer', 13],
  ['Email: shalom.ogungbade@example.com | Phone: +1 555 010 2030', 11],
  ['SKILLS', 13],
  ['TypeScript, Node.js, React, PostgreSQL, Git, REST APIs', 11],
  ['EXPERIENCE', 13],
  ['Software Engineer - Acme Corp (2022 - Present)', 12],
  ['- Built REST APIs in Node.js and TypeScript serving 50k daily requests.', 11],
  ['- Built React dashboards for internal tools.', 11],
  ['- Optimized PostgreSQL queries, cutting report latency 40%.', 11],
  ['Junior Developer - Beta LLC (2020 - 2022)', 12],
  ['- Maintained TypeScript web apps and wrote integration tests.', 11],
  ['EDUCATION', 13],
  ['B.Sc. Computer Science - State University (2016 - 2020)', 11],
];
function esc(s) { return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)'); }
let content = '';
let y = 760;
for (const [text, size] of lines) {
  content += `BT /F1 ${size} Tf 50 ${y} Td (${esc(text)}) Tj ET\n`;
  y -= size + 6;
}
const objs = [];
objs.push('<< /Type /Catalog /Pages 2 0 R >>');
objs.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>');
objs.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
let pdf = '%PDF-1.4\n';
const offsets = [0];
for (let i = 0; i < objs.length; i++) {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
}
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
for (let i = 1; i <= objs.length; i++) pdf += offsets[i].toString().padStart(10, '0') + ' 00000 n \n';
pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
fs.writeFileSync(__dirname + '/test-resume.pdf', pdf, 'latin1');
console.log('written', fs.statSync(__dirname + '/test-resume.pdf').size, 'bytes');
