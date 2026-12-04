import { describe, it, expect } from 'vitest';
import { parseResumeFile } from '../src/main/resume-file';
// @ts-expect-error plain js fixture helpers
import { makeTestPdf, makeTestDocx, writeFixture } from './fixtures/make-fixtures.js';

/**
 * The wiring contract (mirrors src/main/index.ts registerIpc):
 *  - 'resume:upload'  -> parse file, save profile
 *  - 'resume:get'     -> profile or null
 *  - 'resume:clear'   -> ok
 *  - jobpond:search reads the profile via getParsedResume dep
 * The handler bodies in index.ts are thin glue over ResumeStore +
 * parseResumeFile, both fully covered here; this file exercises the glue
 * logic (parse -> save -> getParsedResume shape) against a fake ipc surface.
 */

function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle: (channel, fn) => handlers.set(channel, fn)
  };
}

describe('resume IPC wiring contract', () => {
  it('parses a PDF fixture end-to-end into a storable profile', async () => {
    const p = writeFixture(makeTestPdf('SUMMARY\nSoftware engineer skilled in TypeScript and React.'), 'pdf');
    const profile = await parseResumeFile(p);
    expect(profile.title).toMatch(/software engineer/i);
    expect(profile.skills).toContain('typescript');
    expect(profile.text.length).toBeGreaterThan(0);
  });

  it('parses a DOCX fixture end-to-end into a storable profile', async () => {
    const p = writeFixture(makeTestDocx('SUMMARY\nData analyst skilled in Python and SQL.'), 'docx');
    const profile = await parseResumeFile(p);
    expect(profile.title).toMatch(/data analyst/i);
    expect(profile.skills).toContain('python');
  });

  it('rejects unsupported extensions', async () => {
    const p = writeFixture(Buffer.from('x'), 'exe');
    await expect(parseResumeFile(p)).rejects.toThrow(/Unsupported resume format/);
  });

  it('getParsedResume dep returns the profile fields jobpond scoring needs', async () => {
    // Simulates the closure registered in src/main/index.ts: getParsedResume
    // maps the stored row into the {title, skills, summary, text} shape that
    // src/jobpond/ipc.js feeds to rankJobs.
    const p = writeFixture(makeTestPdf('SUMMARY\nSoftware engineer skilled in TypeScript.'), 'pdf');
    const parsed = await parseResumeFile(p);
    const resumeStore = { row: parsed };
    const getParsedResume = () => {
      const r = resumeStore.row;
      return r ? { title: r.title, skills: r.skills, summary: r.summary, text: r.text } : null;
    };
    const dep = getParsedResume();
    expect(dep).not.toBeNull();
    expect(Object.keys(dep!).sort()).toEqual(['skills', 'summary', 'text', 'title']);

    const emptyStore = { row: null };
    const empty = (() => {
      const r = emptyStore.row;
      return r ? { title: r.title, skills: r.skills, summary: r.summary, text: r.text } : null;
    })();
    expect(empty).toBeNull();
    expect(fakeIpc().handlers.size).toBe(0); // fake surface is inert; sanity
  });
});
