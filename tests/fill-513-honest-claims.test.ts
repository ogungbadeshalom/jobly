import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, ReviewPayload } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #513 — the review card claims what the DOM never holds.
 *
 * The mapped fill values fed the review payload straight from the MAPPING —
 * a field whose fill silently failed (Greenhouse's React-controlled inputs)
 * was still claimed as filled. The claims must follow the FILL OUTCOMES: a
 * field whose read-back never shows the value is reported MISSED (unmapped +
 * unanswered-required), never claimed filled.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-fill-513-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j513',
  title: 'Staff Engineer',
  company: 'Waymo',
  url: 'https://ats.example/j513/apply',
  source: 'greenhouse'
};

const PROFILE = {
  name: 'Ogungbade Shalom',
  email: 'badeshalom@gmail.com',
  phone: '+1 555 010 7788'
};

interface PageState {
  /** DOM value per field selector — what the read-back sees. */
  values: Record<string, string>;
  /** Selectors whose native-setter rung commits (the React rejection sim:
   * a field NOT listed here never holds any value). */
  commits: Set<string>;
}

/** A dispatching fake page: the scrape shape for unknown kinds, the managed/
 * hidden probes, and a REAL read-back keyed by the field selector. Fields in
 * `commits` land through any rung; the others reject every rung (the r510
 * Waymo/Greenhouse anatomy). */
function fakePage(fields: unknown[], st: PageState): Page {
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    locator: ((_s: string) => {
      if (_s === 'form') {
        const btn = { count: async () => 1, first: () => btn, click: async () => {} };
        return { count: async () => 1, locator: () => btn, first: () => btn } as never;
      }
      const stub = {
        count: async () => 1,
        first: () => stub,
        fill: async () => {},
        pressSequentially: async () => {},
        press: async () => {},
        click: async () => {},
        type: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {}
      };
      return stub as never;
    }) as unknown as Page['locator'],
    evaluate: (async (_fn: unknown, arg?: { kind?: string; sel?: string; value?: string }) => {
      const kind = arg?.kind ?? '';
      switch (kind) {
        case 'hiddenCheck':
          return { present: true, hidden: false };
        case 'managedMark':
          return { marked: false };
        case 'readback':
          return {
            found: true,
            value: st.values[arg?.sel ?? ''] ?? '',
            type: 'text',
            selectedLabel: null,
            ariaInvalid: false,
            valid: true,
            alertText: null,
            occludedBy: null
          };
        case 'nativeSet':
          if (st.commits.has(arg?.sel ?? '')) st.values[arg?.sel ?? ''] = arg?.value ?? '';
          return true;
        default:
          return { ok: true, fields, submitText: 'Submit Application' };
      }
    }) as unknown as Page['evaluate'],
    screenshot: async () => Buffer.from('png'),
    waitForTimeout: async () => {}
  };
  return page as Page;
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

const TWO_FIELDS = [
  { id: 'job_application[first_name]', label: 'First Name', nameAttr: 'job_application[first_name]', type: 'text', required: true },
  { id: 'job_application[phone_number]', label: 'Phone Number', nameAttr: 'job_application[phone_number]', type: 'tel', required: true }
];

function agentFor(store: ApplyStore, page: Page, reviews: ReviewPayload[]) {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: (() => PROFILE) as never,
    learnedLookup: () => null,
    onReview: (p) => reviews.push(p),
    onStateChange: () => {},
    launchContext: async () => fakeContext(page)
  });
}

describe('issue #513 — the review claims follow the fill outcomes, not the mapping', () => {
  it('a field whose fill never lands is reported MISSED — unmapped + unanswered-required, never claimed', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    // The Greenhouse sim: first_name LANDS (its rungs commit), phone_number
    // rejects every rung — exactly the r510 asymmetry.
    const st: PageState = {
      values: {},
      commits: new Set(['[name="job_application[first_name]"], [id="job_application[first_name]"]'])
    };
    const reviews: ReviewPayload[] = [];
    const agent = agentFor(store, fakePage(TWO_FIELDS, st), reviews);

    await agent.processJob(JOB.id);

    expect(reviews).toHaveLength(1);
    const claimed = reviews[0].fields.map((f) => f.key);
    // The landed field is claimed with its value…
    expect(claimed).toContain('job_application[first_name]');
    // …the non-landing field is NEVER claimed.
    expect(claimed).not.toContain('job_application[phone_number]');
    // It is honestly reported: unmapped (fillable at review) + unanswered.
    expect(reviews[0].unmapped.map((u) => u.id)).toContain('job_application[phone_number]');
    expect(reviews[0].unansweredRequired).toContain('Phone Number');
    store.close();
  });

  it('every mapped fill missing → zero claims; the card shows the questions, the row stays honest', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const st: PageState = { values: {}, commits: new Set() };
    const reviews: ReviewPayload[] = [];
    const agent = agentFor(store, fakePage(TWO_FIELDS, st), reviews);

    await agent.processJob(JOB.id);

    expect(reviews).toHaveLength(1);
    expect(reviews[0].fields).toEqual([]);
    expect(reviews[0].unmapped.map((u) => u.id).sort()).toEqual([
      'job_application[first_name]',
      'job_application[phone_number]'
    ]);
    expect(reviews[0].unansweredRequired.sort()).toEqual(['First Name', 'Phone Number']);
    store.close();
  });

  it('all fills landing → the claims stand unchanged (the regression guard)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const st: PageState = {
      values: {},
      commits: new Set([
        '[name="job_application[first_name]"], [id="job_application[first_name]"]',
        '[name="job_application[phone_number]"], [id="job_application[phone_number]"]'
      ])
    };
    const reviews: ReviewPayload[] = [];
    const agent = agentFor(store, fakePage(TWO_FIELDS, st), reviews);

    await agent.processJob(JOB.id);

    expect(reviews).toHaveLength(1);
    expect(reviews[0].fields.map((f) => f.key).sort()).toEqual([
      'job_application[first_name]',
      'job_application[phone_number]'
    ]);
    expect(reviews[0].unansweredRequired).toEqual([]);
    store.close();
  });
});