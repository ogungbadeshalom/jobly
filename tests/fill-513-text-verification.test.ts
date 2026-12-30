import { describe, it, expect } from 'vitest';
import { fillOne } from '../src/main/driver';
import type { DriverPage, DriverLocator } from '../src/main/driver';

/**
 * Issue #513 — Greenhouse text-fill non-landing.
 *
 * Greenhouse's React-controlled text inputs silently reject the driver's
 * locator.fill + pressSequentially — the values never land, yet fillOne
 * reported {ok:true} and the review card claimed values the DOM never held.
 * The text fill must VERIFY by DOM read-back and ESCALATE (native setter +
 * input events → click+type → insertText), reporting ok ONLY when the value
 * actually landed — and {ok:false} (reported missed) when it never does.
 */

interface FakeState {
  /** The DOM value per selector — what the read-back sees. */
  value: string;
  /** Whether the native-setter rung commits (the React-rejection sim:
   * typing rungs never commit; the native setter does). */
  nativeSetCommits: boolean;
  /** Every evaluate kind the page saw, in order. */
  kinds: string[];
}

function fakeScope(st: FakeState): DriverPage {
  const stub: DriverLocator = {
    count: async () => 1,
    first: () => stub,
    locator: () => stub,
    nth: () => stub,
    click: async () => {
      st.kinds.push('locator.click');
    },
    fill: async () => {
      st.kinds.push('locator.fill');
    },
    press: async () => {},
    pressSequentially: async () => {
      st.kinds.push('pressSequentially');
    },
    type: async () => {
      st.kinds.push('locator.type');
    },
    selectOption: async () => {},
    setInputFiles: async () => {},
    getAttribute: async () => 'text',
    allTextContents: async () => [],
    evaluate: async () => 'input',
    evaluateAll: async () => []
  };
  return {
    goto: async () => {},
    url: () => 'https://ats.example/apply',
    isClosed: () => false,
    close: async () => {},
    evaluate: (async (_fn: unknown, arg?: { kind?: string; sel?: string; value?: string }) => {
      const kind = arg?.kind ?? '';
      st.kinds.push(kind);
      switch (kind) {
        case 'hiddenCheck':
          return { present: true, hidden: false };
        case 'managedMark':
          return { marked: false };
        case 'readback':
          return {
            found: true,
            value: st.value,
            type: 'text',
            selectedLabel: null,
            ariaInvalid: false,
            valid: true,
            alertText: null,
            occludedBy: null
          };
        case 'nativeSet':
          if (st.nativeSetCommits) st.value = arg?.value ?? '';
          return true;
        default:
          return null;
      }
    }) as unknown as DriverPage['evaluate'],
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    locator: () => stub,
    screenshot: async () => Buffer.from('png')
  };
}

describe('issue #513 — the text fill verifies by read-back and escalates', () => {
  it('escalates to the native setter when the React-controlled input rejects typing, and reports ok only on a verified landing', async () => {
    // Greenhouse sim: locator.fill + pressSequentially are silently rejected
    // (the DOM value stays ''), the native setter + input events COMMIT.
    const st: FakeState = { value: '', nativeSetCommits: true, kinds: [] };
    const res = await fillOne(fakeScope(st), 'first_name', 'Shalom');
    expect(res.ok).toBe(true);
    expect(st.value).toBe('Shalom');
    expect(st.kinds).toContain('pressSequentially');
    expect(st.kinds).toContain('nativeSet');
  });

  it('reports {ok:false} — never a silent claim — when the value never lands on any rung', async () => {
    const st: FakeState = { value: '', nativeSetCommits: false, kinds: [] };
    const res = await fillOne(fakeScope(st), 'email', 'cand@example.com');
    expect(res.ok).toBe(false);
    expect(res.reason).toBeTruthy();
    expect(st.kinds).toContain('nativeSet');
    // the escalation ladder actually ran its rungs: rung 2 is the real
    // click → select-all → per-character retype
    expect(st.kinds).toContain('locator.click');
  });

  it('still reports ok without escalation when the typing lands (the honest common case)', async () => {
    // A well-behaved input: pressSequentially lands (simulated by the page
    // committing on the typing rung's readback — here the page just holds the
    // value from the start, as a pre-filled input would after a successful
    // mechanical fill).
    const st: FakeState = { value: '', nativeSetCommits: true, kinds: [] };
    const scope = fakeScope(st);
    // Make the typing rung itself commit (the common case): the locator stub
    // cannot reach the state, so simulate by committing on the first readback
    // AFTER pressSequentially — monkey-patch via kinds: when pressSequentially
    // ran, the value lands.
    const inner = scope.evaluate as unknown as (
      fn: unknown,
      arg?: { kind?: string; value?: string }
    ) => Promise<unknown>;
    const wrapped = async (fn: unknown, arg?: { kind?: string; value?: string }) => {
      if (arg?.kind === 'readback' && st.kinds.includes('pressSequentially') && !st.value) {
        st.value = 'Shalom';
      }
      return inner(fn, arg);
    };
    (scope as unknown as { evaluate: unknown }).evaluate = wrapped;
    const res = await fillOne(scope, 'first_name', 'Shalom');
    expect(res.ok).toBe(true);
    expect(st.kinds).not.toContain('nativeSet'); // no escalation needed
  });
});