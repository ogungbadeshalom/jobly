import { describe, it, expect } from 'vitest';
import {
  waitForFormReady,
  DEFAULT_FORM_WAIT_TIMEOUT_MS,
  userFacingFormFailure,
  readinessSelectorsFor
} from '../src/main/form-readiness';
import { fingerprintAts } from '../src/main/ats-recipes';

/**
 * Issue #104: iCIMS renders its application form via JS AFTER
 * domcontentloaded, so an immediate scrape sees an empty page and the row
 * fails with "no form found on page". The fix: form-readiness waits
 * (selector-based, not DCL) + retry-with-backoff polling before declaring
 * failure. Tests run against a fake Playwright page whose `evaluate` mimics
 * the DOM: the form simply is not there in the first polls (post-DCL render)
 * and appears later.
 */

interface ProbeState {
  form: boolean;
  fields: number;
}

/** Probe seam: each call consumes the next state; the last one repeats. */
function stateProbe(states: ProbeState[], calls: number[] = []) {
  let i = 0;
  return async (): Promise<{ form: boolean; fields: number } | null> => {
    const state = states[Math.min(i, states.length - 1)];
    calls.push(i);
    i++;
    return state;
  };
}

/** Fake probe-backed page wait with the given states. */
function waitWith(states: ProbeState[], opts: { timeoutMs?: number; url?: string } = {}) {
  const calls: number[] = [];
  const probe = stateProbe(states, calls);
  return {
    result: waitForFormReady(
      { evaluate: async () => null } as never,
      { ...opts, probe: (sel: string[]) => probe(sel) }
    ),
    calls
  };
}

describe('issue #104 — form-readiness wait (selector-based, not DCL)', () => {
  it('waits for the form to appear after DCL and reports success', async () => {
    const { result } = waitWith(
      [
        { form: false, fields: 0 }, // immediately post-DCL: empty
        { form: false, fields: 0 }, // JS still rendering
        { form: true, fields: 9 } // iCIMS form mounts
      ],
      { timeoutMs: 5_000 }
    );
    const r = await result;
    expect(r.ok).toBe(true);
    expect(r.ok && r.fields).toBe(9);
  });

  it('polls with backoff — more than one probe before success', async () => {
    const { calls, result } = waitWith(
      [{ form: false, fields: 0 }, { form: true, fields: 3 }],
      { timeoutMs: 5_000 }
    );
    await result;
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('fails with the user-facing message when the form never appears', async () => {
    const { result } = waitWith([{ form: false, fields: 0 }], { timeoutMs: 250 });
    const r = await result;
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(userFacingFormFailure(r.error)).toBe(
        "This application page didn't load a form — try again or skip."
      );
    }
  }, 10_000);

  it('reports the field-less edge: form present but controls render later', async () => {
    // iCIMS sometimes mounts <form> before its inputs. Readiness requires
    // recognizable FIELDS, not just a bare form shell.
    const { result } = waitWith(
      [
        { form: true, fields: 0 },
        { form: true, fields: 0 },
        { form: true, fields: 6 }
      ],
      { timeoutMs: 5_000 }
    );
    const r = await result;
    expect(r.ok).toBe(true);
    expect(r.ok && r.fields).toBe(6);
  });

  it('has a sane default timeout', () => {
    expect(DEFAULT_FORM_WAIT_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);
    expect(DEFAULT_FORM_WAIT_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });
});

describe('issue #104 — per-ATS readiness strategies', () => {
  it('maps iCIMS URLs to the icims strategy with iCIMS-specific selectors', () => {
    expect(fingerprintAts('https://careers-littelfuse.icims.com/jobs/intro?mobile=0')).toBe('icims');
    const sel = readinessSelectorsFor(
      'https://careers-littelfuse.icims.com/jobs/intro?mobile=0'
    );
    expect(sel.some((s) => /icims/i.test(s))).toBe(true);
    expect(sel).toContain('form');
  });

  it('greenhouse and ashby have readiness selectors including the generic form', () => {
    for (const url of [
      'https://boards.greenhouse.io/company/jobs/123',
      'https://jobs.ashbyhq.com/company/abc'
    ]) {
      const sel = readinessSelectorsFor(url);
      expect(sel).toContain('form');
      expect(sel.length).toBeGreaterThan(1);
    }
  });

  it('falls back to a generic selector set for unknown ATS', () => {
    const sel = readinessSelectorsFor('https://example.com/apply');
    expect(sel).toContain('form');
  });
});
