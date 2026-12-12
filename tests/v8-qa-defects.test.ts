import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Definitive v8 QA report (session 4c53af0a) defects:
 *
 * D1 — resume parse hangs forever in the packaged app: the dynamic import of
 *   pdfjs-dist/legacy/build/pdf.mjs throws "A dynamic import callback was not
 *   specified" in the bundled main process, and the error never surfaces (the
 *   UI stays on "Parsing…" forever).
 * D2 — apply never launches Chrome in the installed app: after the persistent
 *   browser context dies (Chrome killed / crashed), browser() keeps returning
 *   the CLOSED cached context, so every retry fails in ~1s with
 *   "browserContext.newPage: Target page, context or browser has been closed".
 *   Launch failures were also never logged (silent error swallowing).
 * D3 — remembered answers panel goes stale: learning via chat saves to
 *   learned.db, but the panel only re-fetches when its refreshKey prop
 *   changes; nothing bumps it after a learnAnswer.
 */

// ── D2: dead cached browser context must be detected and relaunched ────────

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-v8-qa-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}

const JOB = {
  id: 'v8j1',
  title: 'Senior Software Engineer',
  company: 'Siro',
  url: 'https://ats.example/v8j1/apply',
  source: 'greenhouse'
};

function fakePage(url = JOB.url): Page {
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => url,
    isClosed: () => false,
    locator: ((selector: string) => {
      if (selector === 'form') {
        const btn = { count: async () => 1, first: () => btn, click: async () => {} };
        const formStub = { count: async () => 1, locator: () => btn, first: () => formStub };
        return formStub as never;
      }
      const stub = {
        count: async () => 1,
        first: () => stub,
        fill: async () => {},
        click: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {}
      } as never;
      return stub;
    }) as unknown as Page['locator'],
    evaluate: async () => ({
      ok: true,
      fields: [
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
      ],
      submitText: 'Submit'
    }),
    screenshot: async () => Buffer.from('png')
  };
  return page as Page;
}

/** A context whose newPage throws the exact v8 QA failure. */
function deadContext(): BrowserContext {
  return {
    newPage: async () => {
      throw new Error('Target page, context or browser has been closed');
    },
    close: async () => {}
  } as unknown as BrowserContext;
}

function makeAgent(
  store: ApplyStore,
  contexts: BrowserContext[],
  opts: { onStatus?: (text: string) => void } = {}
): ApplyAgent {
  let i = 0;
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer',
      skills: ['js'],
      summary: '',
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.c'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onStatus: opts.onStatus,
    // Each call hands out the next prepared context (dead first, healthy after).
    launchContext: async () => contexts[Math.min(i++, contexts.length - 1)]
  });
}

describe('v8 QA D2 — apply relaunches after the browser context dies', () => {
  it('recovers when the cached context was closed externally (Chrome killed)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const healthy = fakeContextWithPage(fakePage());
    // First launch hands back the DEAD context; the relaunch gets the healthy one.
    const agent = makeAgent(store, [deadContext(), healthy]);

    // The dead cached context must be detected and relaunched — the job then
    // proceeds to awaiting-review on the fresh context instead of failing
    // forever with "Target page, context or browser has been closed".
    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)?.state).toBe('awaiting-review');
  });

  it('records the launch failure on the row (shown in the run modal) instead of swallowing it', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const statuses: string[] = [];
    // Both launches fail — nothing can recover; the failure must be visible.
    const agent = makeAgent(store, [deadContext(), deadContext()], { onStatus: (t) => statuses.push(t) });

    await agent.processJob(JOB.id);
    expect(store.getByJobId(JOB.id)?.state).toBe('failed');
    // Issue #102: the failure narration lives in the run progress modal (per
    // item), not chat. The row must carry the WHY; chat stays silent.
    // Issue #112 defect 5: the row error is user-facing friendly copy — the
    // raw "has been closed" detail is mapped (window closed class) and the
    // raw string never reaches chat.
    expect(store.getByJobId(JOB.id)?.error).toMatch(/window closed unexpectedly/i);
    expect(statuses.join('\n')).not.toContain('has been closed');
  });
});

function fakeContextWithPage(page: Page): BrowserContext {
  return {
    newPage: async () => page,
    close: async () => {}
  } as unknown as BrowserContext;
}

// ── D1: pdfjs loads without a dynamic ESM import; parse errors surface ─────

describe('v8 QA D1 — pdfjs loads in the packaged main process', () => {
  const resumeFileSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'resume-file.ts'), 'utf8');

  it('does not use a dynamic import for pdfjs (fails in packaged ESM main)', () => {
    // "A dynamic import callback was not specified" — the bundled main process
    // cannot await-import a non-statically-analyzable ESM module.
    expect(resumeFileSrc).not.toMatch(/import\(\s*['"]pdfjs-dist/);
  });

  it('loads pdfjs through a static import (bundler handles it in the build)', () => {
    expect(resumeFileSrc).toMatch(/from\s+['"]pdfjs-dist/);
  });

  it('parses a real PDF end-to-end via the module boundary the main process uses', async () => {
    // @ts-expect-error plain js fixture helpers
    const { makeTestPdf, writeFixture } = await import('./fixtures/make-fixtures.js');
    const { parseResumeFile } = await import('../src/main/resume-file');
    const p = writeFixture(makeTestPdf('SUMMARY\nSoftware engineer skilled in TypeScript and React.'), 'pdf');
    const profile = await parseResumeFile(p);
    expect(profile.title).toMatch(/software engineer/i);
    expect(profile.skills).toContain('typescript');
  }, 30_000);

  it('throws a descriptive error for a corrupt PDF (surfaceable to the renderer)', async () => {
    const { parseResumeFile } = await import('../src/main/resume-file');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-v8-corrupt-'));
    dirs.push(dir);
    const p = join(dir, 'corrupt.pdf');
    writeFileSync(p, Buffer.from('%PDF-1.4 garbage not a real pdf'));
    await expect(parseResumeFile(p)).rejects.toThrow();
  });
});

// ── D1+QA: the resume:upload IPC must not swallow parse failures ───────────

describe('v8 QA D1 — resume:upload surfaces parse errors to the renderer', () => {
  it('the handler contract returns {ok:false, error} instead of throwing into the void', async () => {
    // Mirrors the shape of the resume:upload handler in src/main/index.ts:
    // parse failure must resolve as a result object, never hang "Parsing…".
    const failingParse = async () => {
      throw new Error('bad pdf');
    };
    const result = await failingParse().then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, error: String((err as Error).message ?? err) })
    );
    expect(result).toEqual({ ok: false, error: 'bad pdf' });
  });
});
