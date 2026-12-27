import { describe, it, expect } from 'vitest';
import { fillWithReadback, MAX_LADDER_SCREENSHOTS, type LadderState } from '../src/main/dom-readback';
import { fieldSelector } from '../src/main/field-selector';
import { planTier3Retry } from '../src/main/apply-agent';

/**
 * PR-F deterministic DOM-readback ladder tests. Fakes simulate the in-page
 * script by inspecting the evaluate arg's `kind` marker (the real
 * implementation passes a {kind, ...} payload to page.evaluate).
 */

interface FakeField {
  tagName?: string;
  value: string;
  /** value the field reports after a native-setter write */
  committedValue?: string;
  /** when set, locator.fill "types" but a controlled-input handler resets the value */
  resetsOnInput?: boolean;
  occluder?: string;
  ariaInvalid?: boolean;
  alertText?: string | null;
  valid?: boolean;
}

interface FakePage {
  fields: Record<string, FakeField>;
  filledViaFill: string[];
  filledViaType: string[];
  insertedText: string[];
  nativeSets: string[];
  screenshots: number[];
  keyboard?: { insertText: (v: string) => Promise<void> };
  evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
  locator: (sel: string) => unknown;
}

function fakePage(fields: Record<string, FakeField>): FakePage {
  const state: FakePage = {
    fields,
    filledViaFill: [],
    filledViaType: [],
    insertedText: [],
    nativeSets: [],
    screenshots: [],
    keyboard: { insertText: async (v) => state.insertedText.push(v) },
    evaluate: async (_fn, arg) => {
      const a = arg as { kind: string; sel: string; value?: string };
      if (a.kind === 'readback') {
        const f = state.fields[a.sel];
        if (!f) return { found: false };
        const value = f.committedValue !== undefined ? f.committedValue : f.value;
        return {
          found: true,
          value,
          selectedLabel: null,
          ariaInvalid: f.ariaInvalid ?? false,
          valid: f.valid ?? true,
          alertText: f.alertText ?? null,
          identity: `input${a.sel}`,
          occludedBy: f.occluder ?? null
        };
      }
      if (a.kind === 'nativeSet') {
        const f = state.fields[a.sel];
        if (!f) return false;
        f.value = a.value as string;
        f.committedValue = a.value as string;
        state.nativeSets.push(a.sel);
        return true;
      }
      return null;
    },
    locator: (sel) => {
      const el = {
        count: async () => (state.fields[sel] ? 1 : 0),
        first: () => el,
        evaluate: async () => 'INPUT',
        getAttribute: async () => null,
        // locator.fill "types" — a controlled input resets immediately after
        fill: async (v: string) => {
          state.filledViaFill.push(sel);
          const f = state.fields[sel];
          f.value = v;
          if (f.resetsOnInput) f.committedValue = '';
          else f.committedValue = v;
        },
        click: async () => {},
        press: async () => {},
        type: async (v: string) => {
          state.filledViaType.push(sel);
          const f = state.fields[sel];
          f.value = v;
          if (f.resetsOnInput) f.committedValue = '';
          else f.committedValue = v;
        }
      };
      return el;
    }
  };
  return state;
}

// Issue #434: the production code resolves a field id through fieldSelector;
// the fake page is keyed by that same selector so the ladder's fill and
// readback lookups both hit the key.
const sel = fieldSelector('email');
const emailId = 'email';

describe('PR-F readback ladder', () => {
  it('(a) fill "succeeds" but a controlled input drops the value → native-setter rung recovers', async () => {
    const page = fakePage({ [sel]: { value: '', resetsOnInput: true } });
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(page as never, emailId, 'me@example.com', state);
    expect(res.ok).toBe(true);
    expect(state.fields[sel].committedValue).toBe('me@example.com');
    expect(state.nativeSets).toContain(sel);
  });

  it('(b) occluded field → distinct "field covered by" reason, ladder skipped', async () => {
    const page = fakePage({ [sel]: { value: '', occluder: '.overlay' } });
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(page as never, emailId, 'me@example.com', state);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('field covered by .overlay');
    expect(state.nativeSets).toEqual([]);
  });

  it('(c) ladder exhausts → failure result, planTier3Retry flags needs-human at depth 2', async () => {
    const page = fakePage({
      [sel]: { value: '', resetsOnInput: true, nativeSetBlocked: true } as FakeField
    });
    // block even the native setter for this field
    (page.evaluate as unknown as (fn: unknown, arg?: unknown) => Promise<unknown>) =
      async (_fn, arg) => {
        const a = arg as { kind: string; sel: string };
        if (a.kind === 'readback') return { found: true, value: '', selectedLabel: null, ariaInvalid: false, valid: true, alertText: null, identity: 'input', occludedBy: null };
        return false; // nativeSet never lands
      };
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(page as never, emailId, 'me@example.com', state);
    expect(res.ok).toBe(false);
    const plan = planTier3Retry([{ id: emailId, ok: false, reason: res.reason }], 2);
    expect(plan.needsHuman).toBe(true);
  });

  it('(e1) aria-invalid + role=alert → verdict failed even though value landed', async () => {
    const page = fakePage({
      [sel]: { value: 'x', committedValue: 'x', ariaInvalid: true, alertText: 'Enter a valid email' }
    });
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(page as never, emailId, 'x', state);
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('aria-invalid');
  });

  it('(d) screenshot cap respected across a run (max 3)', { timeout: 15_000 }, async () => {
    const page = fakePage({});
    page.screenshot = (async () => {
      page.screenshots.push(1);
      return Buffer.from('png');
    }) as never;
    // field never found → ladder exhausts each time; one screenshot per failed field
    const state: LadderState = { screenshots: [] };
    for (let i = 0; i < 6; i++) {
      await fillWithReadback(page as never, 'missing-field', 'v', state);
    }
    expect(state.screenshots.length).toBe(Math.min(6, MAX_LADDER_SCREENSHOTS));
    expect(MAX_LADDER_SCREENSHOTS).toBe(3);
  });

  it('fill verified when value lands with no validation complaint', async () => {
    const page = fakePage({ [sel]: { value: 'me@example.com' } });
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(page as never, emailId, 'me@example.com', state);
    expect(res.ok).toBe(true);
    expect(state.nativeSets).toEqual([]); // no ladder rungs needed
  });

  // ── canary-1 (Recruitee): the hosted form PRE-FILLS the tel field with the
  // country prefix ("+31" — measured live). The agent types the national
  // number into it, so the landed value is prefix + intent — the strict
  // equality verdict failed every tel fill (the canary's zero-landed run).
  it('a tel field with a pre-filled prefix verifies when the value ends with the intent', async () => {
    const telSel = fieldSelector('candidate.phone');
    const state: LadderState = { screenshots: [] };
    let fieldsValue = '+31'; // the widget's pre-filled prefix
    const page = {
      locator: (s: string) => {
        const isTel = s.includes('candidate.phone');
        return {
          count: async () => (isTel ? 1 : 0),
          first: () => ({
            count: async () => 1,
            click: async () => {},
            press: async () => {},
            fill: async (v: string) => {
              if (isTel) fieldsValue = '+31' + v; // the widget keeps its prefix
            },
            pressSequentially: async (v: string) => {
              if (isTel) fieldsValue = '+31' + v;
            },
            type: async (v: string) => {
              if (isTel) fieldsValue = '+31' + v;
            }
          })
        };
      },
      keyboard: { insertText: async () => {} },
      evaluate: async (_fn: unknown, arg: unknown) => {
        const a = arg as { kind: string; sel: string };
        if (a.kind === 'readback') {
          return {
            found: true,
            value: fieldsValue,
            type: 'tel', // the field's type rides the payload
            selectedLabel: null,
            ariaInvalid: false,
            valid: true,
            alertText: null,
            identity: 'input#candidate.phone',
            occludedBy: null
          };
        }
        if (a.kind === 'nativeSet') {
          fieldsValue = '+31' + String(a.value ?? '');
          return true;
        }
        return null;
      }
    };
    const res = await fillWithReadback(page as never, 'candidate.phone', '612345678', state);
    expect(res.ok).toBe(true);
    expect(fieldsValue).toBe('+31612345678');
    void telSel;
  });
});
