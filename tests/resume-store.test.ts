import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ResumeStore } from '../src/main/resume-store';
import { extractPdfText, extractDocxText } from '../src/main/resume-file';
import { deriveProfile } from '../src/main/resume-parse';
// @ts-expect-error fixture generators are plain js
import { makeTestPdf, makeTestDocx } from './fixtures/make-fixtures.js';

const dirs: string[] = [];
async function tmpStore(): Promise<ResumeStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-resume-test-'));
  dirs.push(dir);
  return ResumeStore.create(join(dir, 'resume.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const PROFILE = {
  title: 'Software Engineer',
  skills: ['typescript', 'react'],
  summary: 'Builder of things.',
  text: 'Software Engineer ... TypeScript React ...'
};

describe('ResumeStore', () => {
  it('returns null when no resume saved yet', async () => {
    const store = await tmpStore();
    expect(store.get()).toBeNull();
    store.close();
  });

  it('saves and reads a profile', async () => {
    const store = await tmpStore();
    const saved = store.save(PROFILE as never, 'cv.pdf');
    expect(saved.title).toBe('Software Engineer');
    expect(saved.skills).toEqual(['typescript', 'react']);
    expect(saved.fileName).toBe('cv.pdf');
    expect(store.get()!.title).toBe('Software Engineer');
    store.close();
  });

  it('persists to disk and reopens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-resume-test-'));
    dirs.push(dir);
    const dbPath = join(dir, 'resume.db');
    const s1 = await ResumeStore.create(dbPath);
    s1.save(PROFILE as never, 'cv.docx');
    s1.close();
    const s2 = await ResumeStore.create(dbPath);
    expect(s2.get()!.skills).toEqual(['typescript', 'react']);
    s2.close();
  });

  it('upserts: only one profile row ever', async () => {
    const store = await tmpStore();
    store.save(PROFILE as never);
    store.save({ ...PROFILE, title: 'New Title' } as never);
    expect(store.get()!.title).toBe('New Title');
    store.close();
  });

  it('clear() empties the profile', async () => {
    const store = await tmpStore();
    store.save(PROFILE as never);
    store.clear();
    expect(store.get()).toBeNull();
    store.close();
  });
});

describe('file parsing fixtures', () => {
  it('extracts text from a real PDF via pdfjs-dist', async () => {
    const pdf = makeTestPdf('SUMMARY\nSoftware engineer building TypeScript services.');
    const text = await extractPdfText(pdf);
    expect(text).toContain('Software engineer');
    const profile = deriveProfile(text);
    expect(profile.skills).toContain('typescript');
  });

  it('extracts text from a real DOCX via mammoth', async () => {
    const docx = makeTestDocx('SUMMARY\nData analyst with Python and SQL experience.');
    const text = await extractDocxText(docx);
    expect(text).toContain('Data analyst');
    const profile = deriveProfile(text);
    expect(profile.skills).toContain('python');
  });
});
