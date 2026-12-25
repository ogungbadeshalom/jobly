import { describe, it, expect } from 'vitest';
import {
  type RealismDeps,
  TYPE_JITTER_MIN_MS,
  TYPE_JITTER_MAX_MS,
  DWELL_MIN_MS,
  DWELL_MAX_MS,
  MOUSE_STEPS_MIN,
  MOUSE_STEPS_MAX,
  jitterMs,
  pageDwellMs,
  humanizeMouse,
  fillWorkdayCombobox
} from '../src/main/input-realism';
import { fillOne } from '../src/main/driver';
import { fingerprintAts } from '../src/main/ats-recipes';

/** Deterministic LCG rng so jitter bounds are assertable, not flaky. */
function seededRng(seed = 42): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

/** Injectable clock: records delays instead of sleeping (PR-G test seam). */
function delaySpy(): { delay: RealismDeps['delay']; calls: number[] } {
  const calls: number[] = [];
  return { calls, delay: async (ms: number) => void calls.push(ms) };
}

/** Minimal DriverPage double for fillOne's non-select paths. */
function fakeFieldPage(opts: {
  tag?: string;
  type?: string | null;
  keyboard?: { insertText: (v: string) => Promise<void> };
}) {
  const calls = {
    fill: [] as string[],
    seq: [] as Array<{ value: string; delay?: number }>,
    insertText: [] as string[],
    clicks: 0
  };
  const locator = {
    count: async () => 1,
    evaluate: async () => opts.tag ?? 'input',
    click: async () => void calls.clicks++,
    getAttribute: async (name: string) =>
      name === 'type' ? (opts.type ?? null) : null,
    fill: async (v: string) => void calls.fill.push(v),
    pressSequentially: async (v: string, o?: { delay?: number }) =>
      void calls.seq.push({ value: v, delay: o?.delay }),
    press: async () => {},
    selectOption: async () => {},
    setInputFiles: async () => {},
    allTextContents: async () => [],
    evaluateAll: async () => [],
    locator: () => ({ count: async () => 0, allTextContents: async () => [], evaluateAll: async () => [] }),
    first() {
      return this;
    },
    nth() {
      return this;
    }
  };
  const page = {
    locator: () => locator,
    evaluate: async () => null,
    keyboard: opts.keyboard
  };
  return { page: page as never, calls };
}

describe('PR-G jitter bounds (injected rng — behavior, not exact timings)', () => {
  it('typing jitter stays within 25–70ms for every roll', () => {
    const rng = seededRng();
    for (let i = 0; i < 500; i++) {
      const ms = jitterMs(rng, TYPE_JITTER_MIN_MS, TYPE_JITTER_MAX_MS);
      expect(ms).toBeGreaterThanOrEqual(TYPE_JITTER_MIN_MS);
      expect(ms).toBeLessThanOrEqual(TYPE_JITTER_MAX_MS);
    }
  });

  it('page dwell stays within the 20–60s band', () => {
    const rng = seededRng(7);
    for (let i = 0; i < 200; i++) {
      const ms = pageDwellMs(rng);
      expect(ms).toBeGreaterThanOrEqual(DWELL_MIN_MS);
      expect(ms).toBeLessThanOrEqual(DWELL_MAX_MS);
    }
  });

  it('humanizeMouse uses 8–20 move steps, a couple of wheel scrolls, and the injected delay', async () => {
    const { delay, calls } = delaySpy();
    const moves: Array<[number, number]> = [];
    const wheels: number[] = [];
    const page = {
      mouse: {
        move: async (x: number, y: number) => void moves.push([x, y]),
        wheel: async (_dx: number, dy: number) => void wheels.push(dy)
      }
    };
    const ok = await humanizeMouse(page, { rng: seededRng(3), delay });
    expect(ok).toBe(true);
    expect(moves.length).toBeGreaterThanOrEqual(MOUSE_STEPS_MIN);
    expect(moves.length).toBeLessThanOrEqual(MOUSE_STEPS_MAX);
    expect(wheels.length).toBe(2); // "a couple" of scrolls
    expect(calls.length).toBeGreaterThan(0); // delays went through the injected clock
  });

  it('humanizeMouse is a no-op (false) when the page has no mouse handle', async () => {
    expect(await humanizeMouse({}, { rng: seededRng(), delay: async () => {} })).toBe(false);
  });
});

describe('PR-G fillOne realism tiers', () => {
  it('(a) identity field (type=email) is typed via pressSequentially with 25–70ms jitter — not fill', async () => {
    const { page, calls } = fakeFieldPage({ tag: 'input', type: 'email' });
    const realism: RealismDeps = { rng: seededRng(), delay: async () => {} };
    const res = await fillOne(page, 'job_application[email]', 'me@example.com', realism);
    expect(res.ok).toBe(true);
    expect(calls.fill).toEqual(['']); // clear-first only — never an instant value set
    expect(calls.seq).toHaveLength(1);
    expect(calls.seq[0].value).toBe('me@example.com');
    expect(calls.seq[0].delay).toBeGreaterThanOrEqual(TYPE_JITTER_MIN_MS);
    expect(calls.seq[0].delay).toBeLessThanOrEqual(TYPE_JITTER_MAX_MS);
  });

  it('(a) identity detection also fires on name/phone-shaped field ids with type=text', async () => {
    for (const id of ['job_application[full_name]', 'phone-number', 'phoneNumber']) {
      const { page, calls } = fakeFieldPage({ tag: 'input', type: 'text' });
      const res = await fillOne(page as never, id, 'x', { rng: seededRng(), delay: async () => {} });
      expect(res.ok).toBe(true);
      expect(calls.seq).toHaveLength(1);
      expect(calls.fill).toEqual(['']);
    }
  });

  it('(b) long textarea content is TYPED per-character (owner directive, r17) — never pasted', async () => {
    const inserted: string[] = [];
    const { page, calls } = fakeFieldPage({
      tag: 'textarea',
      keyboard: { insertText: async (v) => void inserted.push(v) }
    });
    const res = await fillOne(page as never, 'cover_letter', 'a long story'.repeat(50), {
      rng: seededRng(),
      delay: async () => {}
    });
    expect(res.ok).toBe(true);
    expect(inserted).toEqual([]); // no paste-class insertText
    expect(calls.fill).toEqual(['']); // cleared first, nothing else
    expect(calls.seq).toHaveLength(1); // per-character typing
    expect(calls.seq[0].value).toBe('a long story'.repeat(50));
  });

  it('a textarea without a page keyboard handle still TYPED via pressSequentially', async () => {
    const { page, calls } = fakeFieldPage({ tag: 'textarea' });
    const res = await fillOne(page as never, 'cover_letter', 'text', {
      rng: seededRng(),
      delay: async () => {}
    });
    expect(res.ok).toBe(true);
    expect(calls.fill).toEqual(['']);
    expect(calls.seq.map((s) => s.value)).toEqual(['text']);
  });

  it('non-identity short fields are TYPED (owner directive) — no instant fill', async () => {
    const { page, calls } = fakeFieldPage({ tag: 'input', type: 'text' });
    const res = await fillOne(page as never, 'job_application[portfolio_url]', 'https://x.dev', {
      rng: seededRng(),
      delay: async () => {}
    });
    expect(res.ok).toBe(true);
    expect(calls.fill).toEqual(['']); // clear-first only
    expect(calls.seq.map((s) => s.value)).toEqual(['https://x.dev']);
  });

  it('realism is optional — without it typing uses a fixed 25ms cadence', async () => {
    const { page, calls } = fakeFieldPage({ tag: 'input', type: 'email' });
    const res = await fillOne(page as never, 'email', 'me@example.com');
    expect(res.ok).toBe(true);
    expect(calls.fill).toEqual(['']);
    expect(calls.seq).toHaveLength(1);
    expect(calls.seq[0].value).toBe('me@example.com');
    expect(calls.seq[0].delay).toBe(25);
  });

  it('(r18) a radio choice question is CLICKED by matching label text — never typed', async () => {
    const radioClicks: Array<{ qid: string; answer: string }> = [];
    const locator = {
      count: async () => 1,
      first: () => locator,
      evaluate: async () => 'input',
      getAttribute: async (n: string) => (n === 'type' ? 'radio' : null),
      fill: async () => {},
      pressSequentially: async () => {}
    };
    const page = {
      locator: () => locator,
      // fillOne's radio branch passes {qid, answer} — simulate the in-page
      // label-match + click, recording what the engine asked for. The click
      // REGISTERS (checked: true) on the first try.
      evaluate: async (fn: unknown, arg?: unknown) => {
        const src = String(fn);
        if (arg && typeof arg === 'object' && 'qid' in (arg as object)) {
          const a = arg as { qid: string; answer: string };
          radioClicks.push({ qid: a.qid, answer: a.answer });
          void src;
          return { clicked: true, checked: true };
        }
        return 'input';
      }
    };
    const res = await fillOne(
      page as never,
      'c0f08b2e-9f23-4726-81fc-f6d16bd683ed_4aeb7703-4b54-4040-98c9-2c864e733736',
      'Full professional fluency'
    );
    expect(res.ok).toBe(true);
    expect(radioClicks).toEqual([
      { qid: 'c0f08b2e-9f23-4726-81fc-f6d16bd683ed_4aeb7703-4b54-4040-98c9-2c864e733736', answer: 'Full professional fluency' }
    ]);
  });

  it('(r18 #434 gap 4) a FLAKY choice click is retried with backoff until the radio reports checked', async () => {
    const evaluateCalls: number[] = [];
    const delays: number[] = [];
    let attempt = 0;
    const locator = {
      count: async () => 1,
      first: () => locator,
      evaluate: async () => 'input',
      getAttribute: async (n: string) => (n === 'type' ? 'radio' : null),
      fill: async () => {},
      pressSequentially: async () => {}
    };
    const page = {
      locator: () => locator,
      // r18 live: 2/3 choice groups clicked first try; one flaked — the click
      // did not register. Simulate: the radio reports checked only on the
      // third attempt.
      evaluate: async (_fn: unknown, arg?: unknown) => {
        if (arg && typeof arg === 'object' && 'qid' in (arg as object)) {
          attempt += 1;
          evaluateCalls.push(attempt);
          return { clicked: true, checked: attempt >= 3 };
        }
        return 'input';
      }
    };
    const res = await fillOne(page as never, 'choice-group', 'Yes', {
      rng: seededRng(),
      delay: async (ms: number) => void delays.push(ms)
    });
    expect(res.ok).toBe(true);
    expect(evaluateCalls).toEqual([1, 2, 3]); // three click attempts
    expect(delays).toEqual([250, 500]); // backoff BETWEEN attempts
  });

  it('(r18 #434 gap 4) an unmatched choice answer fails fast — retrying cannot match what is not there', async () => {
    const locator = {
      count: async () => 1,
      first: () => locator,
      evaluate: async () => 'input',
      getAttribute: async (n: string) => (n === 'type' ? 'radio' : null),
      fill: async () => {},
      pressSequentially: async () => {}
    };
    const page = {
      locator: () => locator,
      evaluate: async (_fn: unknown, arg?: unknown) => {
        if (arg && typeof arg === 'object' && 'qid' in (arg as object)) {
          return { clicked: false, checked: false }; // no label matched
        }
        return 'input';
      }
    };
    const res = await fillOne(page as never, 'choice-group', 'Nonexistent option');
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('no matching option for choice answer');
  });
});

describe('PR-G Workday combobox recipe', () => {
  function comboboxPage(opts: { role: string | null; optionCount: number[] }) {
    const calls = { clicks: 0, seq: [] as string[], presses: [] as string[], fills: [] as string[] };
    const locator = {
      count: async () => 1,
      click: async () => void calls.clicks++,
      getAttribute: async (n: string) => (n === 'role' ? opts.role : null),
      pressSequentially: async (v: string) => void calls.seq.push(v),
      press: async (k: string) => void calls.presses.push(k),
      fill: async (v: string) => void calls.fills.push(v),
      evaluate: async () => 'input',
      allTextContents: async () => [],
      evaluateAll: async () => [],
      locator: () => ({
        count: async () => opts.optionCount.shift() ?? 0,
        allTextContents: async () => [],
        evaluateAll: async () => []
      }),
      first() {
        return this;
      },
      nth() {
        return this;
      }
    };
    return { page: { locator: () => locator, evaluate: async () => null } as never, calls };
  }

  it('click → type → wait for listbox → Enter; never selectOption', async () => {
    const { delay, calls: delayCalls } = delaySpy();
    const { page, calls } = comboboxPage({ role: 'combobox', optionCount: [0, 0, 3] });
    const ok = await fillWorkdayCombobox(page, 'workdayState', 'California', {
      rng: seededRng(),
      delay
    });
    expect(ok).toBe(true);
    expect(calls.clicks).toBe(1);
    expect(calls.seq).toEqual(['California']);
    expect(calls.presses).toContain('Enter');
    expect(calls.fills).toEqual([]);
    expect(delayCalls.length).toBeGreaterThan(0); // listbox wait polled via injected clock
  });

  it('a plain (non-combobox) input returns false without clicking', async () => {
    const { page, calls } = comboboxPage({ role: null, optionCount: [] });
    const ok = await fillWorkdayCombobox(page, 'regularInput', 'x', {
      rng: seededRng(),
      delay: async () => {}
    });
    expect(ok).toBe(false);
    expect(calls.clicks).toBe(0);
    expect(calls.seq).toEqual([]);
  });
});

describe('PR-G Workday fingerprint + dwell wiring constants', () => {
  it('workday URLs fingerprint as the workday ATS', () => {
    expect(fingerprintAts('https://wday1.myworkdayjobs.com/en-US/Careers')).toBe('workday');
    expect(fingerprintAts('https://company.wd5.myworkdayjobs.com/job')).toBe('workday');
  });
});
