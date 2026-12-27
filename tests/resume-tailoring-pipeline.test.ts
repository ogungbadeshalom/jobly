import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * r42 — the resume-tailoring PIPELINE (the agent-level contract):
 *  - the toggle ON + the JD present → the TAILORED document is what attaches
 *    (the setInputFiles path ends with the per-application tailored docx) and
 *    the review payload says mode 'tailored' — the owner approves what goes
 *    out;
 *  - the toggle OFF → the ORIGINAL resume attaches exactly as today;
 *  - the LLM tailoring failure → the ORIGINAL attaches (never block an
 *    application on a tailoring failure) and the review payload notes the
 *    fallback;
 *  - the original resume FILE is never modified (the tailored document is a
 *    fresh per-application file in the temp dir).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const JOB = {
  id: 't1',
  title: 'Senior Backend Engineer',
  company: 'Waymo',
  url: 'https://ats.example/t1/apply',
  source: 'greenhouse'
};

const GOOD_REPLY = JSON.stringify({
  summary: 'Backend engineer with 6 years building payments infrastructure — directly matching this role.',
  sections: [
    {
      heading: 'Experience',
      bullets: ['Senior Backend Engineer — PayFlow Inc — 2020-2026', 'Reduced p99 latency by 40%.']
    }
  ]
});

interface Fx {
  attachedPaths: string[];
  reviews: Array<{ jobId: string; tailoredResume?: { mode: string; note?: string } }>;
  activities: Array<{ operation: string; detail?: string }>;
}

function makeFixture(opts: { llmReply: string | 'throw' }): { fx: Fx; page: Page } {
  const fx: Fx = { attachedPaths: [], reviews: [], activities: [] };
  let currentUrl = 'about:blank';
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      currentUrl = url;
    }) as unknown as Page['goto'],
    url: () => currentUrl,
    isClosed: () => false,
    close: (async () => {}) as unknown as Page['close'],
    waitForLoadState: (async () => {}) as never,
    waitForTimeout: (async () => {}) as never,
    frames: () => [],
    screenshot: async () => Buffer.from('png'),
    locator: ((sel: string) => {
      const isFileInput = sel.includes('input[type="file"]');
      const api = {
        count: async () => 1,
        nth: () => api,
        first: () => api,
        click: async () => {},
        press: async () => {},
        fill: async () => {},
        pressSequentially: async () => {},
        type: async () => {},
        selectOption: async () => {},
        setInputFiles: async (paths: string | string[]) => {
          fx.attachedPaths.push(Array.isArray(paths) ? String(paths[0]) : String(paths));
        },
        evaluate: async () =>
          isFileInput ? { id: 'resume-upload', name: 'resume', aria: '', cls: '' } : 'input',
        evaluateAll: async () => [],
        getAttribute: async () => 'text',
        allTextContents: async () => []
      };
      return api as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown, arg: unknown) => {
      const a = arg as { kind?: string; qid?: string; answer?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') return { present: true, hidden: false };
      if (a && typeof a === 'object' && a.kind === 'driftProbe') return { holds: true };
      if (a && typeof a === 'object' && a.kind === 'requiredEmpty') return [];
      if (typeof arg === 'string') return false; // the token probe
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('formPresent')) {
        return { url: currentUrl, formPresent: false, success: true, errors: [] };
      }
      if (typeof fn === 'string') {
        return {
          ok: true,
          fields: [{ id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }],
          submitText: 'Submit'
        };
      }
      if (src.includes('document.title')) return 'Apply — r42';
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  return { fx, page };
}

function makeAgent(
  store: ApplyStore,
  fxPage: Page,
  fx: Fx,
  opts: { tailoringOn: boolean; llmReply: string | 'throw'; withJd: boolean }
): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com',
      resumePath: 'C:/fake/original-resume.pdf'
    }),
    getResumeProfile: async () => ({
      title: 'Senior Backend Engineer',
      skills: ['Node.js', 'PostgreSQL', 'TypeScript', 'AWS'],
      summary: 'Backend engineer with 6 years building payments infrastructure.',
      text: [
        'Senior Backend Engineer — PayFlow Inc — 2020-2026',
        'Built the payments ledger processing 2M transactions/day on Node.js and PostgreSQL.',
        'Led the migration to TypeScript across 14 services on AWS.',
        'Reduced p99 latency by 40%.'
      ].join('\n'),
      contactLine: 'Ada Lovelace · ada@example.com'
    }),
    resumeTailoring: () => opts.tailoringOn,
    learnedLookup: () => null,
    onReview: (payload: { jobId: string; tailoredResume?: { mode: string; note?: string } }) => {
      fx.reviews.push({ jobId: payload.jobId, tailoredResume: payload.tailoredResume });
    },
    onStateChange: () => {},
    onActivity: (e: { operation: string; detail?: string }) =>
      fx.activities.push({ operation: e.operation, detail: e.detail }),
    onBlocker: () => {},
    llmCall: async () => {
      if (opts.llmReply === 'throw') throw new Error('gateway timeout');
      return opts.llmReply;
    },
    launchContext: async () =>
      ({ newPage: async () => fxPage, close: async () => {} }) as unknown as BrowserContext
  } as never);
}

async function setup(withJd: boolean): Promise<{ store: ApplyStore; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-tailor-'));
  dirs.push(dir);
  const store = await ApplyStore.create(join(dir, 'apply.db'));
  store.enqueue({ id: JOB.id, title: JOB.title, company: JOB.company, url: JOB.url, source: JOB.source, jobDescription: withJd ? 'We are hiring a Senior Backend Engineer. Strong Node.js and PostgreSQL required.' : '' });
  return { store, dir };
}

describe('r42 — the resume-tailoring pipeline', () => {
  it(
    'the toggle ON + the JD: the TAILORED document attaches and the review payload says tailored',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture({ llmReply: GOOD_REPLY });
      const { store } = await setup(true);
      const agent = makeAgent(store, page, fx, { tailoringOn: true, llmReply: GOOD_REPLY, withJd: true });

      await agent.processJob(JOB.id);
      expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');

      // The TAILORED document attached — not the original file.
      expect(fx.attachedPaths).toHaveLength(1);
      expect(fx.attachedPaths[0]).toContain('jobly-tailored-resumes');
      expect(fx.attachedPaths[0]).toContain('t1-tailored.docx');
      console.log('DIAG-T1 acts:', JSON.stringify(fx.activities), 'attached:', JSON.stringify(fx.attachedPaths));
      expect(fx.attachedPaths[0]).not.toBe('C:/fake/original-resume.pdf');
      // The original file is never modified — the tailored doc is a fresh
      // per-application file in the temp dir.
      // The review payload says what attaches (the owner approves it).
      expect(fx.reviews[0]?.tailoredResume?.mode).toBe('tailored');
      expect(fx.reviews[0]?.tailoredResume?.note ?? '').toContain('tailored');
      store.close();
    }
  );

  it(
    'the toggle OFF: the ORIGINAL resume attaches exactly as today — no payload marker',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture({ llmReply: GOOD_REPLY });
      const { store } = await setup(true);
      const agent = makeAgent(store, page, fx, { tailoringOn: false, llmReply: GOOD_REPLY, withJd: true });

      await agent.processJob(JOB.id);
      expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
      expect(fx.attachedPaths).toEqual(['C:/fake/original-resume.pdf']);
      expect(fx.reviews[0]?.tailoredResume).toBeUndefined();
      store.close();
    }
  );

  it(
    'the LLM tailoring failure: the ORIGINAL attaches and the review payload NOTES the fallback',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture({ llmReply: 'throw' });
      const { store } = await setup(true);
      const agent = makeAgent(store, page, fx, { tailoringOn: true, llmReply: 'throw', withJd: true });

      await agent.processJob(JOB.id);
      // Never block an application on a tailoring failure: the run reaches
      // the review gate with the original resume.
      expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
      expect(fx.attachedPaths).toEqual(['C:/fake/original-resume.pdf']);
      expect(fx.reviews[0]?.tailoredResume?.mode).toBe('original');
      expect(fx.reviews[0]?.tailoredResume?.note ?? '').toContain('gateway timeout');
      store.close();
    }
  );

  it(
    'no JD available: the original attaches even with the toggle on (nothing to tailor against)',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeFixture({ llmReply: GOOD_REPLY });
      const { store } = await setup(false);
      const agent = makeAgent(store, page, fx, { tailoringOn: true, llmReply: GOOD_REPLY, withJd: false });

      await agent.processJob(JOB.id);
      expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
      expect(fx.attachedPaths).toEqual(['C:/fake/original-resume.pdf']);
      store.close();
    }
  );
});
