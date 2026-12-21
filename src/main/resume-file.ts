/**
 * Resume file parsing: PDF via pdfjs-dist, DOCX via mammoth.
 *
 * Both are pure JS/WASM — no native modules, no node-gyp. This module is the
 * only place that touches the parsing libs; tests inject fixtures through
 * `extractText`, `deriveProfile` stays in resume-parse.ts.
 */
import mammoth from 'mammoth';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { deriveProfile, ResumeProfile } from './resume-parse';

export type { ResumeProfile };

/**
 * v8 QA D1: the previous dynamic ESM import of pdfjs threw "A dynamic import
 * callback was not specified" in the NSIS-packaged main process, so resume
 * parsing hung on "Parsing…" forever. pdfjs v6 ships only .mjs builds, so we
 * import both statically — pdfjs is main-process only and electron-vite
 * handles static imports in the packaged build.
 *
 * Without a real Worker in the main process, pdfjs falls back to a "fake
 * worker" that dynamically imports workerSrc — the same dynamic-import
 * mechanism that fails when packaged. Registering the worker module as
 * `globalThis.pdfjsWorker` makes pdfjs use it on the main thread directly
 * (no dynamic import, no real Worker thread) in both dev and packaged runs.
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

/** Extract plain text from a PDF buffer using pdfjs-dist. */
export async function extractPdfText(data: Uint8Array): Promise<string> {
  // pdfjs v6 rejects Buffer instances — hand it a plain Uint8Array copy.
  const bytes = new Uint8Array(data);
  const doc = await pdfjs.getDocument({
    data: bytes,
    // pdfjs needs a worker; in the Electron main process we can run without one
    // (main-thread parsing) by disabling the worker, or point at the bundled one.
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
  }).promise;

  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    // Join items on a page; insert a newline between text items that look like
    // separate lines (pdfjs gives y-ordered items, we just join with space and
    // let normalizeText tidy up — but newlines preserve section headers, so we
    // emit a newline when there's a vertical gap between items).
    let lastY: number | null = null;
    let pageText = '';
    for (const item of content.items as Array<{ str?: string; transform?: number[] }>) {
      if (typeof item.str !== 'string') continue;
      const y = item.transform ? item.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) {
        pageText += '\n';
      } else if (pageText && !pageText.endsWith('\n')) {
        pageText += ' ';
      }
      pageText += item.str;
      if (y !== null) lastY = y;
    }
    pages.push(pageText);
    page.cleanup();
  }
  if (typeof (doc as unknown as { destroy?: () => Promise<void> }).destroy === 'function') {
    await doc.destroy();
  } else {
    (doc as unknown as { cleanup: () => void }).cleanup();
  }
  return pages.join('\n');
}

/** Extract plain text from a DOCX buffer using mammoth. */
export async function extractDocxText(data: Uint8Array): Promise<string> {
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(data) });
  return value;
}

/** Uploaded resume copies live in their own folder so a filename can never collide with app data. */
export function resumesDir(userData: string): string {
  return path.join(userData, 'resumes');
}

/**
 * Resolve a stored resume's local path, confined to resumesDir. Legacy
 * uploads (userData root) still resolve when the name has a resume extension,
 * so a tampered file_name can't point the apply agent at an app database.
 */
export function storedResumePath(userData: string, fileName: string): string | undefined {
  const base = path.basename(fileName);
  if (!base || base === '.' || base === '..') return undefined;
  const current = path.join(resumesDir(userData), base);
  if (fs.existsSync(current)) return current;
  if (/\.(pdf|docx|doc|txt)$/i.test(base)) {
    const legacy = path.join(userData, base);
    if (fs.existsSync(legacy)) return legacy;
  }
  return current;
}

/**
 * Parse a resume file into a profile. Dispatches on extension:
 * .pdf -> pdfjs, .docx/.doc -> mammoth, .txt -> raw.
 */
export async function parseResumeFile(filePath: string): Promise<ResumeProfile> {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const lower = filePath.toLowerCase();
  let text: string;
  if (lower.endsWith('.pdf')) {
    text = await extractPdfText(data);
  } else if (lower.endsWith('.docx')) {
    text = await extractDocxText(data);
  } else if (lower.endsWith('.txt') || lower.endsWith('.doc')) {
    text = Buffer.from(data).toString('utf8');
  } else {
    throw new Error(`Unsupported resume format: ${filePath}. Use PDF, DOCX or TXT.`);
  }
  return deriveProfile(text);
}
