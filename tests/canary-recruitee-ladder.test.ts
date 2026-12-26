import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { fillWithReadback } from '../src/main/dom-readback';
import { fieldSelector } from '../src/main/field-selector';
import type { LadderState } from '../src/main/dom-readback';

const window = new JSDOM().window;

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

  // ── r28 (#463): the MEASURED anatomy — every field is 0×0 (offsetParent
  // null) behind a display:none ANCESTOR; the fields' own style is visible.
  // locator.fill waits for actionability → TIMES OUT (~60s/field — the
  // measured 3-minute fill) → the throw escaped Rung 0 before the
  // native-setter rung that the live commit test PROVED works. The ladder:
  // Rung 0's actionability failure falls through, and the native-setter rung
  // lands the value.
  it('a HIDDEN-CONTAINER form (0×0 fields) lands values through the native-setter rung — Rung 0 never throws through', async () => {
    const field: RadixField = { dom: '', state: '', nativeCommits: true };
    const log: string[] = [];
    // The measured hidden-form behavior: locator.fill NEVER returns (the
    // actionability wait) — it rejects after the caller's timeout window.
    const page = radixPage(field, log);
    (page as { locator: unknown }).locator = (sel: string) => {
      log.push(`locator ${sel.slice(0, 30)}`);
      return {
        count: async () => 1,
        first: () => ({
          count: async () => 1,
          click: async () => {
            throw new Error('locator.fill: timeout 30000ms exceeded — element is not visible');
          },
          press: async () => {
            throw new Error('locator.press: timeout 30000ms exceeded — element is not visible');
          },
          fill: async (v: string) => {
            void v;
            throw new Error('locator.fill: timeout 30000ms exceeded — element is not visible');
          },
          pressSequentially: async (v: string) => {
            void v;
            throw new Error('locator.pressSequentially: timeout 30000ms exceeded — element is not visible');
          },
          type: async (v: string) => {
            void v;
            throw new Error('locator.type: timeout 30000ms exceeded — element is not visible');
          }
        })
      };
    };
    const state: LadderState = { screenshots: [] };
    const res = await fillWithReadback(
      page as never,
      'candidate.name',
      'Ada Lovelace',
      state
    );
    expect(res.ok).toBe(true); // the native-setter rung landed it
    expect(field.dom).toBe('Ada Lovelace');
    expect(state.nativeSets).toContain(fieldSelector('candidate.name'));
    // No screenshot flood: the ladder never reached the capture.
    expect(state.screenshots.length).toBe(0);
  });
});

describe('canary r28 — the hidden-container fixture mirrors the live DOM', () => {
  it('the measured anatomy: a display:none ancestor hides every field (0×0 rects, visible own style)', () => {
    const dom = new JSDOM(
      `<html><body>
        <div style="display:none">
          <form class="sc-1ntuzce-6">
            <input type="text" name="candidate.name" required>
          </form>
        </div>
      </body></html>`
    );
    const input = dom.window.document.querySelector('input[name="candidate.name"]')!;
    // jsdom mirrors the browser: the ancestor's display:none gives a 0×0
    // rect and null offsetParent even though the field's own style is clear.
    expect(input.getBoundingClientRect().width).toBe(0);
    expect(input.getBoundingClientRect().height).toBe(0);
    expect(input.offsetParent).toBeNull();
    // And the native setter + input dispatch commits (the r28 live commit
    // test's mechanism, reproduced in jsdom).
    const setter = Object.getOwnPropertyDescriptor(
      (window.HTMLInputElement.prototype),
      'value'
    )?.set;
    setter?.call(input, 'CDP Native Set Test');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    expect((input as HTMLInputElement).value).toBe('CDP Native Set Test');
  });
});
