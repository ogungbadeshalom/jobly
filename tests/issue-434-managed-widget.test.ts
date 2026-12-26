import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  MANAGED_WIDGET_SCRIPT,
  MANAGED_WIDGET_SYNC_SCRIPT,
  driveManagedWidget
} from '../src/main/managed-widget';
import { fillOne } from '../src/main/driver';
import { fillWithReadback, type LadderState } from '../src/main/dom-readback';

/**
 * r18 (#434 gap 3): Ashby's location question is a MANAGED widget — the
 * scrape keys it by the hidden companion input (`_systemfield_location`),
 * while the visible control is a nameless `input[role=combobox]` autocomplete
 * in the same field container. Driving the hidden input does nothing (r18:
 * needs-human on every Ashby form with a location question), and Playwright
 * refuses to fill a hidden control outright.
 *
 * The contract: when the field a scrape id resolves to is a hidden/zero-size
 * companion, find the visible widget in its field container, drive it like a
 * human (click → clear → per-char type → Enter), and mirror the value into
 * the hidden companion (native setter + input/change/blur) so the app
 * binding — and the readback — see the value.
 */

const LOCATION_HTML = `
  <html><body>
    <div class="ashby-application-form-field-entry">
      <label for="8187262b-5430-4273-81f0-8f78214e8cd8">Where are you based?</label>
      <div class="_inputContainer_">
        <input name="_systemfield_location" type="hidden" value="">
        <input role="combobox" class="_input_ ashby-application-form-input-autocomplete"
               placeholder="Start typing...">
      </div>
    </div>
  </body></html>`;

const runScript = (script: (a: never) => unknown, html: string, arg: unknown): unknown => {
  const dom = new JSDOM(html);
  const f = new Function(
    'document',
    'window',
    `"use strict"; return (${script.toString()})(${JSON.stringify(arg ?? null)});`
  );
  return f(dom.window.document, dom.window);
};

describe('managed-widget detection (in-page script, jsdom)', () => {
  it('marks the visible combobox companion of a hidden input', () => {
    const dom = new JSDOM(LOCATION_HTML);
    const f = new Function(
      'document',
      'window',
      `return (${MANAGED_WIDGET_SCRIPT.toString()})(${JSON.stringify({
        kind: 'managedMark',
        id: '_systemfield_location'
      })});`
    );
    const r = f(dom.window.document, dom.window) as { marked: boolean };
    expect(r.marked).toBe(true);
    // The mark lands on the VISIBLE combobox in the SAME document.
    expect(
      dom.window.document.querySelector('[data-jobly-managed-target="1"]')
    ).not.toBeNull();
    expect(
      dom.window.document
        .querySelector('[data-jobly-managed-target="1"]')
        ?.getAttribute('role')
    ).toBe('combobox');
  });

  it('does not mark a visible control (normal fill path stays)', () => {
    const html = `<html><body><input name="email" type="email"></body></html>`;
    const r = runScript(MANAGED_WIDGET_SCRIPT, html, { kind: 'managedMark', id: 'email' }) as {
      marked: boolean;
    };
    expect(r.marked).toBe(false);
  });

  it('does not mark when the hidden companion has no visible sibling', () => {
    const html = `<html><body><input name="solitary" type="hidden"></body></html>`;
    const r = runScript(MANAGED_WIDGET_SCRIPT, html, {
      kind: 'managedMark',
      id: 'solitary'
    }) as {
      marked: boolean;
    };
    expect(r.marked).toBe(false);
  });
});

describe('driveManagedWidget (fake page, behavior)', () => {
  function fakePage(widgetValue: string | null) {
    const calls: string[] = [];
    const hidden = { value: '' };
    const page = {
      evaluate: async (fn: unknown, arg: unknown) => {
        const a = arg as { kind: string; value?: string };
        if (a.kind === 'managedMark') return { marked: true };
        if (a.kind === 'managedSync') {
          hidden.value = a.value as string;
          return true;
        }
        if (a.kind === 'managedVerify') {
          // r20 (#451 companion): the widget's LIVE value after the drive —
          // null = no verification available; '' = the value did not stick.
          return { value: widgetValue };
        }
        return null;
      },
      locator: (sel: string) => ({
        count: async () => (sel.includes('jobly-managed-target') ? 1 : 0),
        first: () => ({
          click: async () => void calls.push(`click ${sel}`),
          fill: async (v: string) => void calls.push(`fill ${sel}=${v}`),
          pressSequentially: async (v: string) => void calls.push(`type ${sel}=${v}`),
          press: async (k: string) => void calls.push(`press ${sel}=${k}`)
        })
      }),
      hidden,
      calls
    };
    return page;
  }

  it('clicks, clears, per-char types, presses Enter, and syncs the hidden companion', async () => {
    const page = fakePage('Amsterdam'); // the value stuck on the widget
    const ok = await driveManagedWidget(page as never, '_systemfield_location', 'Amsterdam', { selectPollMs: 50 });
    expect(ok).toBe('ok');
    expect(page.calls).toEqual([
      'click [data-jobly-managed-target="1"]',
      'fill [data-jobly-managed-target="1"]=', // clear-first
      'type [data-jobly-managed-target="1"]=Amsterdam',
      'press [data-jobly-managed-target="1"]=Enter'
    ]);
    expect(page.hidden.value).toBe('Amsterdam');
  });

  it("reports 'failed' when the driven value did not stick on the widget (r20)", async () => {
    const page = fakePage(''); // the controlled widget reset the value
    const ok = await driveManagedWidget(page as never, '_systemfield_location', 'Amsterdam', { selectPollMs: 50 });
    expect(ok).toBe('failed');
  });

  it("reports 'failed' when the widget value cannot be verified", async () => {
    const page = fakePage(null);
    const ok = await driveManagedWidget(page as never, '_systemfield_location', 'Amsterdam', { selectPollMs: 50 });
    expect(ok).toBe('failed');
  });

  it("returns 'not-marked' when nothing is marked (never drives blind)", async () => {
    const page = fakePage('Amsterdam');
    (page as { evaluate: unknown }).evaluate = async () => ({ marked: false });
    const ok = await driveManagedWidget(page as never, 'email', 'x', { selectPollMs: 50 });
    expect(ok).toBe('not-marked');
    expect(page.calls).toEqual([]);
  });

  // ── r23 (#457 follow-ups): Ashby's combobox is a TYPE-AHEAD — blind Enter
  // does not commit the value; the matching dropdown option must be selected
  // (clicked) before the sync/verify.
  it('selects the matching dropdown option when the type-ahead offers one — no blind Enter', async () => {
    const page = fakePage('Amsterdam');
    (page as { evaluate: unknown }).evaluate = async (fn: unknown, arg: unknown) => {
      const a = arg as { kind: string; value?: string };
      if (a.kind === 'managedMark') return { marked: true };
      if (a.kind === 'managedSelect') return { found: true, optionText: 'Amsterdam' };
      if (a.kind === 'managedSync') {
        page.hidden.value = a.value as string;
        return true;
      }
      if (a.kind === 'managedVerify') return { value: 'Amsterdam' };
      return null;
    };
    const ok = await driveManagedWidget(page as never, '_systemfield_location', 'Amsterdam', {
      selectPollMs: 50
    });
    expect(ok).toBe('ok');
    // The option was SELECTED — no blind Enter after it.
    expect(page.calls).not.toContain('press [data-jobly-managed-target="1"]=Enter');
  });

  it('falls back to Enter when no dropdown option matches, and still verifies', async () => {
    const page = fakePage('Amsterdam');
    (page as { evaluate: unknown }).evaluate = async (fn: unknown, arg: unknown) => {
      const a = arg as { kind: string; value?: string };
      if (a.kind === 'managedMark') return { marked: true };
      if (a.kind === 'managedSelect') return { found: false };
      if (a.kind === 'managedSync') {
        page.hidden.value = a.value as string;
        return true;
      }
      if (a.kind === 'managedVerify') return { value: 'Amsterdam' };
      return null;
    };
    const ok = await driveManagedWidget(page as never, '_systemfield_location', 'Amsterdam', {
      selectPollMs: 50
    });
    expect(ok).toBe('ok');
    expect(page.calls).toContain('press [data-jobly-managed-target="1"]=Enter');
  });

  // ── r24: the re-drive's value didn't persist. Root cause chain: (a) the
  // option click can trigger a re-render that REPLACES the combobox element —
  // the mark attribute vanishes and the verify read an unmarked (missing)
  // widget; (b) when the drive failed, the readback LADDER ran anyway and its
  // insertText-into-focused rung typed UNCOMMITTED text into the combobox,
  // which the marked-widget readback then reported as landed — a false
  // success (r24: "the managed drive ran, the value didn't persist").
  it('RE-MARKS the widget when a re-render clears the mark, then verifies the value appears', async () => {
    let marks = 0;
    let renderedValue = ''; // Ashby commits the value only after the re-mark
    const page = {
      evaluate: async (_fn: unknown, arg: unknown) => {
        const a = arg as { kind: string; value?: string };
        if (a.kind === 'managedMark') {
          marks += 1;
          renderedValue = 'Amsterdam'; // the re-mark lands with the committed value
          return { marked: true };
        }
        if (a.kind === 'managedSelect') return { found: true, optionText: 'Amsterdam' };
        if (a.kind === 'managedSync') return true;
        if (a.kind === 'managedVerify') {
          // the mark vanished on the first read (re-render); the re-mark
          // restores it with the committed value
          return { value: marks >= 2 ? 'Amsterdam' : '' };
        }
        return null;
      },
      locator: (sel: string) => ({
        count: async () => 1,
        first: () => ({
          click: async () => {},
          fill: async () => {},
          pressSequentially: async () => {},
          press: async () => {}
        })
      })
    };
    const ok = await driveManagedWidget(page as never, '_systemfield_location', 'Amsterdam', {
      selectPollMs: 20
    });
    expect(ok).toBe('ok');
    expect(marks).toBeGreaterThanOrEqual(2); // the re-mark happened
    void renderedValue;
  });

  it('reports FAILED (not ok) when the value never sticks — and never lets the ladder mask it', async () => {
    const ladderRungs: string[] = [];
    const page = {
      evaluate: async (_fn: unknown, arg: unknown) => {
        const a = arg as { kind: string };
        if (a.kind === 'managedMark') return { marked: true };
        if (a.kind === 'managedSelect') return { found: true, optionText: 'Amsterdam' };
        if (a.kind === 'managedSync') return true;
        if (a.kind === 'managedVerify') return { value: '' }; // NEVER sticks
        if (a.kind === 'readback') {
          ladderRungs.push('readback');
          return { found: false };
        }
        return null;
      },
      locator: (sel: string) => {
        ladderRungs.push(`locator ${sel.slice(0, 24)}`);
        return {
          count: async () => 0, // nothing for the ladder to fill
          first: () => ({
            click: async () => ladderRungs.push('click'),
            press: async (k: string) => ladderRungs.push(`press ${k}`),
            fill: async (v: string) => ladderRungs.push(`fill ${v}`),
            pressSequentially: async (v: string) => ladderRungs.push(`seq ${v}`)
          })
        };
      },
      keyboard: {
        insertText: async (v: string) => ladderRungs.push(`insertText ${v}`)
      }
    };
    const res = await fillWithReadback(
      page as never,
      '_systemfield_location',
      'Amsterdam',
      { screenshots: [] } as never
    );
    // The drive's failure is reported HONESTLY — the ladder must not run its
    // masking rungs (insertText/native-set) against a type-ahead it can't
    // commit.
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/did not stick/i);
    expect(ladderRungs.join('|')).not.toContain('insertText');
  });
});

describe('wiring: the ladder and fillOne route managed widgets through the drive', () => {
  it('fillWithReadback lands the value via the managed drive when the hidden fill throws', async () => {
    const hidden = { value: '' };
    const state: LadderState = { screenshots: [] };
    const page = {
      // Playwright-honest: locator construction is LAZY (never throws); the
      // HIDDEN companion throws only when its fill is actually attempted —
      // exactly what a real page does on locator.fill(hiddenInput).
      locator: (s: string) => {
        const isHiddenCompanion = s.includes('_systemfield_location');
        return {
          count: async () => 1,
          first: () => ({
            click: async () => {
              if (isHiddenCompanion) throw new Error('cannot fill a hidden input');
            },
            fill: async (v: string) => {
              if (isHiddenCompanion) throw new Error('cannot fill a hidden input');
              void v;
            },
            pressSequentially: async (v: string) => {
              if (isHiddenCompanion) throw new Error('cannot fill a hidden input');
              void v;
            },
            press: async () => {
              if (isHiddenCompanion) throw new Error('cannot fill a hidden input');
            }
          })
        };
      },
      evaluate: async (fn: unknown, arg: unknown) => {
        const a = arg as { kind: string; sel: string; value?: string };
        if (a.kind === 'managedMark') return { marked: true };
        if (a.kind === 'managedSync') {
          hidden.value = a.value as string;
          return true;
        }
        if (a.kind === 'managedVerify') return { value: 'Amsterdam' }; // sticky
        if (a.kind === 'readback') {
          return {
            found: true,
            value: hidden.value,
            selectedLabel: null,
            ariaInvalid: false,
            valid: true,
            alertText: null,
            identity: 'input#_systemfield_location',
            occludedBy: null
          };
        }
        return null;
      }
    };
    const res = await fillWithReadback(
      page as never,
      '_systemfield_location',
      'Amsterdam',
      state
    );
    expect(res.ok).toBe(true);
    expect(hidden.value).toBe('Amsterdam');
    expect(state.nativeSets).toEqual([]); // the managed drive, not the setter rung
  });

  it('fillOne drives the managed widget when the id resolves to a hidden companion', async () => {
    const page = {
      evaluate: async (fn: unknown, arg: unknown) => {
        const a = arg as { kind: string };
        if (a.kind === 'managedMark') return { marked: true };
        if (a.kind === 'managedSync') return true;
        if (a.kind === 'managedVerify') return { value: 'Amsterdam' }; // sticky
        return null;
      },
      locator: (sel: string) => ({
        // The hidden companion EXISTS (that is what the scrape keyed) — and
        // the marked widget resolves too. first() returns a FULL locator
        // (count included) the way Playwright's does.
        count: async () => 1,
        first: () => ({
          count: async () => 1,
          click: async () => {},
          fill: async () => {},
          pressSequentially: async () => {},
          press: async () => {},
          evaluate: async () => 'input',
          getAttribute: async () => null
        })
      })
    };
    const res = await fillOne(page as never, '_systemfield_location', 'Amsterdam');
    expect(res.ok).toBe(true);
  });
});
