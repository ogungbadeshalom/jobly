import { describe, it, expect } from 'vitest';
import { fillWithReadback } from '../src/main/dom-readback';
import type { LadderState } from '../src/main/dom-readback';

/**
 * Canary round-1/r26 — the Recruitee hosted form (MEASURED live, The Talent
 * Institute): a Radix/React form whose inputs are REACT-CONTROLLED —
 * `locator.fill`'s value gets RESET by the framework (the controlled state
 * wins), and the value commits only through the NATIVE SETTER + an
 * input/change event dispatch (React's onChange fires, the form state
 * updates, the value sticks). The round-1 canary: 16 fields scraped, 3
 * minutes of typing, ZERO values landed — the ladder's typing rungs ran
 * FIRST and its native-setter rung (the one that works) came LAST, after
 * the retries were exhausted.
 *
 * The contract: for a React-controlled input (fill lands, the readback
 * shows the value did NOT take), the ladder escalates to the native-setter
 * rung IMMEDIATELY (before the click+type/insertText rungs) and verifies.
 */

interface RadixField {
  /** The value the DOM shows right now. */
  dom: string;
  /** The value React's state holds (what a re-render would restore). */
  state: string;
  /** Whether the native-setter + events path commits into React state. */
  nativeCommits: boolean;
}

function radixPage(field: RadixField, log: string[]) {
  return {
    locator: (sel: string) => {
      log.push(`locator ${sel.slice(0, 30)}`);
      return {
        count: async () => 1,
        first: () => ({
          count: async () => 1,
          click: async () => void log.push('click'),
          press: async (k: string) => void log.push(`press ${k}`),
          // locator.fill: sets the DOM value; React's controlled state
          // RESETS it on the next tick (the framework wins).
          fill: async (v: string) => {
            log.push(`fill ${v.slice(0, 12)}`);
            field.dom = v;
            field.dom = field.state; // the controlled reset
          },
          pressSequentially: async (v: string) => {
            log.push(`seq ${v.slice(0, 12)}`);
            field.dom = field.state; // per-char keys: the controlled reset wins too
          },
          type: async (v: string) => {
            log.push(`type ${v.slice(0, 12)}`);
            field.dom = field.state;
          }
        })
      };
    },
    keyboard: {
      insertText: async (v: string) => {
        log.push(`insertText ${v.slice(0, 12)}`);
        field.dom = field.state; // the paste-class reset wins too
      }
    },
    evaluate: async (fn: unknown, arg: unknown) => {
      const src = typeof fn === 'string' ? fn : fn.toString();
      const a = arg as { kind: string; sel: string; value?: string };
      if (a.kind === 'readback') {
        return {
          found: true,
          value: field.dom,
          selectedLabel: null,
          ariaInvalid: false,
          valid: true,
          alertText: null,
          identity: 'input',
          occludedBy: null
        };
      }
      if (a.kind === 'nativeSet') {
        // The native setter + input/change events: React's onChange fires,
        // the form state updates, the value COMMITS (the measured fix).
        log.push(`nativeSet ${String(a.value).slice(0, 12)}`);
        if (field.nativeCommits) {
          field.state = a.value as string;
          field.dom = a.value as string;
          return true;
        }
        return true; // the DOM value set even when React ignores it
      }
      void src;
      return null;
    },
    screenshot: async () => Buffer.from('png')
  };
}

const RADIX_HTML = `
  <html><body>
    <form>
      <input type="text" id="input-candidate.name-radix-:R197l9r6l:"
             name="candidate.name" placeholder="Full name" required>
    </form>
  </body></html>`;

describe('canary r26 — the Recruitee Radix/React ladder', () => {
  it('a React-controlled input that resets locator.fill lands via an EARLY native-setter rung', async () => {
    const field: RadixField = { dom: '', state: '', nativeCommits: true };
    const log: string[] = [];
    const dom = new (await import('jsdom')).JSDOM(RADIX_HTML);
    void dom;
    const page = radixPage(field, log);
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(
      page as never,
      'candidate.name',
      'Ada Lovelace',
      state
    );
    expect(res.ok).toBe(true);
    expect(field.dom).toBe('Ada Lovelace'); // the value STUCK
    // The native-setter rung ran BEFORE the click+type rung (the measured
    // React control flow — typing rungs can't win on a controlled input).
    const nativeIdx = log.findIndex((l) => l.startsWith('nativeSet'));
    const clickIdx = log.findIndex((l) => l === 'click');
    expect(nativeIdx).toBeGreaterThan(-1);
    expect(clickIdx).toBe(-1); // the click+type rung never needed
  });

  it('a form whose React state ignores even the native setter fails honestly (no false success)', async () => {
    const field: RadixField = { dom: '', state: '', nativeCommits: false };
    const log: string[] = [];
    const page = radixPage(field, log);
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(
      page as never,
      'candidate.name',
      'Ada Lovelace',
      state
    );
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/did not take|React/i);
  });
});
