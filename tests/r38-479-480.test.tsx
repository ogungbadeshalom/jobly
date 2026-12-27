// @vitest-environment jsdom
// r38 fixes — #479 (CRITICAL) and #480 (HIGH), one PR.
//
// #479 (CRITICAL): the cross-job answer leak. The review dialog's answers
// state lives in a panel that stays mounted across jobs, so in continuous
// mode the PREVIOUS row's answers rode into the next job's submit — r38:
// "YesNoNoMicrosoft Excel…" (job 1's choice-radio answers) materialized in
// Waymo's email field at the re-drive. Fix: the answer set is bounded to the
// CURRENT row at the honest boundary (doSubmit filters to this row's plan +
// review-payload ids) AND the panel resets its typed answers per payload.
//
// #480 (HIGH): the evidence-check ordering. Validation evidence (stale
// error chips in a persisting SPA form DOM) condemned REAL submissions —
// r38: a 201 POST + "All done!" confirmation recorded as failed
// (FORM_VALIDATION candidate.cv) because the confirmation rendered AFTER the
// first probe. Fix: a failed verdict gets ONE delayed re-probe before
// validation is consulted — only a CONFIRMED re-failed (no submission
// evidence on the re-probe either) fails the row; uncertainty becomes
// unknown-submit, never a false failed.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { JSDOM } from 'jsdom';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { ApplyPanel, type ApplicationRowView, type ReviewPayloadView } from '../src/renderer/ApplyPanel';
import type { BrowserContext, Page } from 'playwright-core';

const dirs: string[] = [];
afterEach(() => {
  cleanup();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// ─────────────────────────── #479 — the agent-side answer scoping ────────

const JOBS = [
  { id: 'j1', title: 'Cain Watters Role', company: 'Cain Watters', url: 'https://cainwattersassociates.recruitee.com/o/1', source: 'recruitee' },
  { id: 'j2', title: 'Waymo Role', company: 'Waymo', url: 'https://jobs.greenhouse.io/waymo/j/2', source: 'greenhouse' }
] as const;

const fieldsFor = (url: string): Array<{ id: string; label: string; nameAttr: string; type: string; required: boolean }> =>
  url.includes('recruitee.com')
    ? [
        { id: 'candidate-email-1', label: 'Email Address', nameAttr: 'candidate-email-1', type: 'email', required: false },
        { id: 'q-choices-1', label: 'Authorized to work?', nameAttr: 'q-choices-1', type: 'text', required: false }
      ]
    : [
        { id: 'candidate-email-2', label: 'Email Address', nameAttr: 'candidate-email-2', type: 'email', required: false },
        { id: 'q-note-2', label: 'Anything else?', nameAttr: 'q-note-2', type: 'text', required: false }
      ];

interface LeakFx {
  gotos: string[];
  fills: Array<{ url: string; sel: string; value: string }>;
  newPageCalls: number;
}

function makeLeakFixture(): { fx: LeakFx; page: Page } {
  const fx: LeakFx = { gotos: [], fills: [], newPageCalls: 0 };
  const dom = new JSDOM('<html><body><input name="candidate-email-1"><input name="q-choices-1"><input name="candidate-email-2"><input name="q-note-2"></body></html>');
  const doc = dom.window.document;
  let currentUrl = 'about:blank';
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      fx.gotos.push(url);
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
      const el = doc.querySelector(sel) as HTMLInputElement | null;
      const api = {
        count: async () => (el ? 1 : 0),
        first: () => api,
        click: async () => {},
        press: async () => {},
        fill: async (v: string) => {
          fx.fills.push({ url: currentUrl, sel, value: v });
          if (el) el.value = v;
        },
        pressSequentially: async (v: string) => {
          fx.fills.push({ url: currentUrl, sel, value: v });
          if (el) el.value = v;
        },
        type: async () => {},
        selectOption: async () => {},
        setInputFiles: async () => {},
        evaluate: async () => 'input',
        evaluateAll: async () => [],
        getAttribute: async () => 'text',
        allTextContents: async () => []
      };
      return api as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown, arg: unknown) => {
      const a = arg as { kind?: string; sel?: string; value?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') {
        const present = !!doc.querySelector(String(a.sel ?? ''));
        return { present, hidden: false };
      }
      if (a && typeof a === 'object' && a.kind === 'managedSync') {
        const el = doc.querySelector(String(a.sel ?? '')) as HTMLInputElement | null;
        if (!el) return false;
        el.value = String(a.value ?? '');
        fx.fills.push({ url: currentUrl, sel: String(a.sel), value: String(a.value) });
        return true;
      }
      if (a && typeof a === 'object' && a.kind === 'readback') {
        const el = doc.querySelector(String(a.sel ?? '')) as HTMLInputElement | null;
        return {
          found: !!el,
          value: el?.value ?? '',
          selectedLabel: null,
          ariaInvalid: false,
          valid: true,
          alertText: null,
          identity: 'input',
          occludedBy: null
        };
      }
      if (a && typeof a === 'object' && a.kind === 'requiredEmpty') return [];
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('formPresent')) {
        return { url: currentUrl, formPresent: false, success: true, errors: [] };
      }
      if (typeof fn === 'string') {
        return { ok: true, fields: fieldsFor(currentUrl), submitText: 'Submit' };
      }
      if (src.includes('document.title')) return 'Apply — r38';
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  return { fx, page: page as Page };
}

function makeLeakAgent(store: ApplyStore, fxPage: Page): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onActivity: () => {},
    onBlocker: () => {},
    llmCall: async () => '{"mappings":{}}',
    launchContext: async () =>
      ({ newPage: async () => fxPage, close: async () => {} }) as unknown as BrowserContext
  } as never);
}

describe('#479 (CRITICAL) — the answer set is bounded to the current row', () => {
  it(
    'a two-job sequence: job 2\u2019s submit contains ZERO of job 1\u2019s answer values',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeLeakFixture();
      const dir = mkdtempSync(join(tmpdir(), 'jobly-479-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      for (const j of JOBS) store.enqueue(j);
      const agent = makeLeakAgent(store, page);

      // The continuous sequence: job 1 parks (its review answers typed), then
      // job 2 parks (the panel state carries job 1's typed answers).
      await agent.processJob(JOBS[0].id);
      await agent.processJob(JOBS[1].id);
      expect(store.getByJobId('j1')!.state).toBe('awaiting-review');
      expect(store.getByJobId('j2')!.state).toBe('awaiting-review');

      // Job 1's dialog answers leak into job 2's submit (the r38 shape: the
      // choice answers concatenated, materializing in the next employer's
      // form fields at the re-drive/fill).
      await agent.submit('j2', {
        'q-choices-1': 'YesNoNoMicrosoft Excel…',
        'candidate-email-2': 'ada@example.com'
      });

      // Job 2's OWN answer landed; job 1's leaked value appears NOWHERE in
      // the fill log.
      const job2Fills = fx.fills.filter((f) => f.url === JOBS[1].url);
      expect(job2Fills.some((f) => f.value === 'ada@example.com')).toBe(true);
      expect(
        job2Fills.some((f) => f.value.includes('YesNoNoMicrosoft Excel')),
        `job 1's answers leaked into job 2's form: ${JSON.stringify(job2Fills)}`
      ).toBe(false);

      store.close();
    }
  );
});

// ─────────────────────────── #480 — the evidence-check ordering ──────────

const E480_JOB = {
  id: 'e1',
  title: 'Cain Watters Role',
  company: 'Cain Watters',
  url: 'https://cainwattersassociates.recruitee.com/o/9',
  source: 'recruitee'
};

function makeEvidenceFixture(probes: Array<{ url: string; formPresent: boolean; success: boolean; errors: string[] }>): {
  fx: { events: string[] };
  page: Page;
} {
  const fx = { events: [] as string[] };
  let currentUrl = 'about:blank';
  let probe = 0;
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
    locator: ((_sel: string) => {
      const api = {
        count: async () => 1,
        first: () => api,
        click: async () => {
          fx.events.push('click');
        },
        press: async () => {},
        fill: async () => {},
        pressSequentially: async () => {},
        type: async () => {},
        selectOption: async () => {},
        setInputFiles: async () => {},
        evaluate: async () => 'input',
        evaluateAll: async () => [],
        getAttribute: async () => 'text',
        allTextContents: async () => []
      };
      return api as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown, arg: unknown) => {
      const a = arg as { kind?: string } | null;
      if (a && typeof a === 'object' && a.kind === 'hiddenCheck') return { present: true, hidden: false };
      if (a && typeof a === 'object' && a.kind === 'requiredEmpty') return [];
      if (a && typeof a === 'object' && a.kind === 'readback') {
        return { found: true, value: '', selectedLabel: null, ariaInvalid: false, valid: true, alertText: null, identity: 'input', occludedBy: null };
      }
      const src = typeof fn === 'string' ? fn : (fn as { toString(): string }).toString();
      if (src.includes('formPresent')) {
        const r = probes[Math.min(probe, probes.length - 1)];
        probe += 1;
        fx.events.push(`probe:${r.success ? 'success' : r.errors.length > 0 ? 'errors' : 'clean'}`);
        return { ...r, url: currentUrl };
      }
      if (typeof fn === 'string') {
        return {
          ok: true,
          fields: [{ id: 'candidate-email', label: 'Email Address', nameAttr: 'candidate-email', type: 'email', required: false }],
          submitText: 'Submit'
        };
      }
      if (src.includes('document.title')) return 'Apply';
      return '<html><body></body></html>';
    }) as unknown as Page['evaluate']
  };
  return { fx, page: page as Page };
}

function makeEvidenceAgent(store: ApplyStore, fxPage: Page, reprobeDelayMs: number): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer', skills: ['js'], summary: '', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    onActivity: () => {},
    onBlocker: () => {},
    llmCall: async () => '{"mappings":{}}',
    evidenceReprobeDelayMs: reprobeDelayMs,
    launchContext: async () =>
      ({ newPage: async () => fxPage, close: async () => {} }) as unknown as BrowserContext
  } as never);
}

describe('#480 (HIGH) — the evidence check runs before validation condemns', () => {
  it(
    'a stale-validation first probe + a 201/confirmation re-probe resolves SUBMITTED, never failed',
    { timeout: 30_000 },
    async () => {
      const { fx, page } = makeEvidenceFixture([
        { url: E480_JOB.url, formPresent: true, success: false, errors: ['FORM_VALIDATION candidate.cv'] },
        { url: E480_JOB.url, formPresent: false, success: true, errors: [] }
      ]);
      const dir = mkdtempSync(join(tmpdir(), 'jobly-480-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      store.enqueue(E480_JOB);
      const agent = makeEvidenceAgent(store, page, 1);

      await agent.processJob(E480_JOB.id);
      expect(store.getByJobId(E480_JOB.id)!.state).toBe('awaiting-review');
      await agent.submit(E480_JOB.id);
      await new Promise((r) => setTimeout(r, 100));

      // The r38 inversion: a REAL submission (201 + the confirmation) must
      // never be recorded failed.
      expect(store.getByJobId(E480_JOB.id)!.state).toBe('submitted');
      expect(fx.events).toContain('probe:errors');
      expect(fx.events).toContain('probe:success');
      store.close();
    }
  );

  it(
    'a CONFIRMED validation rejection (both probes fail) stays honestly failed',
    { timeout: 30_000 },
    async () => {
      const { page } = makeEvidenceFixture([
        { url: E480_JOB.url, formPresent: true, success: false, errors: ['FORM_VALIDATION candidate.cv'] },
        { url: E480_JOB.url, formPresent: true, success: false, errors: ['FORM_VALIDATION candidate.cv'] }
      ]);
      const dir = mkdtempSync(join(tmpdir(), 'jobly-480-'));
      dirs.push(dir);
      const store = await ApplyStore.create(join(dir, 'apply.db'));
      store.enqueue(E480_JOB);
      const agent = makeEvidenceAgent(store, page, 1);

      await agent.processJob(E480_JOB.id);
      await agent.submit(E480_JOB.id);
      await new Promise((r) => setTimeout(r, 100));

      expect(store.getByJobId(E480_JOB.id)!.state).toBe('failed');
      expect(store.getByJobId(E480_JOB.id)!.error ?? '').toContain('candidate.cv');
      store.close();
    }
  );
});

// ─────────────────────────── #479 — the panel resets per payload ─────────

describe('#479 — the review dialog resets its typed answers per job', () => {
  it('typed answers from job 1 never prefill job 2\u2019s dialog', () => {
    const queue: ApplicationRowView[] = [
      { job_id: 'j1', title: 'A', company: 'Cain Watters', url: '', source: '', state: 'awaiting-review', error: '' },
      { job_id: 'j2', title: 'B', company: 'Waymo', url: '', source: '', state: 'awaiting-review', error: '' }
    ];
    const review1: ReviewPayloadView = {
      jobId: 'j1',
      fields: [],
      unmapped: [{ id: 'q-choices-1', label: 'Authorized to work?' }],
      screenshot: null
    };
    const review2: ReviewPayloadView = {
      jobId: 'j2',
      fields: [],
      unmapped: [{ id: 'q-note-2', label: 'Anything else?' }],
      screenshot: null
    };
    const submitted: Array<Record<string, string>> = [];
    const { rerender } = render(
      <ApplyPanel queue={queue} review={review1} onSubmit={(_id, a) => submitted.push(a)} onLearn={() => {}} />
    );
    const input1 = screen.getAllByPlaceholderText('Your answer…')[0]!;
    fireEvent.change(input1, { target: { value: 'YesNoNoMicrosoft Excel…' } });

    // Job 2's payload arrives (the panel stays mounted — the tab contract).
    rerender(<ApplyPanel queue={queue} review={review2} onSubmit={(_id, a) => submitted.push(a)} onLearn={() => {}} />);
    const input2 = screen.getAllByPlaceholderText('Your answer…')[0]!;
    expect(input2.value).toBe('');

    // Answer job 2's OWN question (the Approve button gates on it) and
    // submit — the payload must carry job 2's answer ONLY.
    fireEvent.change(input2, { target: { value: 'Noted' } });
    fireEvent.click(screen.getByRole('button', { name: /submit application/i }));
    expect(submitted).toHaveLength(1);
    expect(JSON.stringify(submitted[0])).not.toContain('YesNoNoMicrosoft Excel');
  });
});
