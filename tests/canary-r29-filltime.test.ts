import { describe, it, expect } from 'vitest';
import { fillOne } from '../src/main/driver';

/**
 * r29 (#463): the FILL-TIME ladder (fillOne) has no hidden-container
 * fall-through — #467's guard landed only in the re-drive's fillWithReadback.
 * The measured Recruitee anatomy: every field 0×0 rect / offsetParent null
 * behind a display:none ancestor → locator.fill waits for actionability →
 * THROWS → the whole fill fails ('could not fill any fields') before any
 * native-setter commit. The live CDP check proved the native setter + events
 * COMMITS on those hidden fields.
 *
 * The contract: fillOne pre-checks the geometry — a 0×0-rect field routes to
 * the native-setter commit path instead of the actionability-throwing
 * locator.fill.
 */

describe('r29 — the fill-time hidden-container fall-through (fillOne)', () => {
  it('a 0×0-rect hidden field commits through the native-setter path instead of throwing', async () => {
    const calls: string[] = [];
    let committed = '';
    const page = {
      evaluate: async (fn: unknown, arg: unknown) => {
        const a = arg as { kind: string; sel: string; value?: string };
        if (a.kind === 'hiddenCheck') {
          calls.push('hiddenCheck');
          return { present: true, hidden: true }; // the measured 0×0 anatomy
        }
        if (a.kind === 'managedSync') {
          calls.push('nativeSet');
          committed = a.value as string;
          return true;
        }
        return null;
      },
      locator: (sel: string) => {
        calls.push(`locator ${sel.slice(0, 24)}`);
        return {
          count: async () => 1,
          first: () => ({
            count: async () => 1,
            click: async () => {},
            press: async () => {},
            // The measured behavior: locator.fill on a 0×0 field waits for
            // actionability → THROWS.
            fill: async () => {
              throw new Error('locator.fill: Timeout 30000ms exceeded — element is not visible');
            },
            pressSequentially: async () => {
              throw new Error('locator.pressSequentially: Timeout 30000ms exceeded — element is not visible');
            },
            evaluate: async () => 'input',
            getAttribute: async (n: string) => (n === 'type' ? 'text' : null)
          })
        };
      }
    };
    const res = await fillOne(page as never, 'candidate.name', 'Ada Lovelace');
    expect(res.ok).toBe(true);
    expect(committed).toBe('Ada Lovelace');
    // The native-setter path ran INSTEAD of the throwing locator.fill.
    expect(calls).toContain('nativeSet');
    expect(calls.filter((c) => c.startsWith('locator')).length).toBeLessThanOrEqual(1);
  });

  it('a VISIBLE field keeps the normal typing path (the geometric check never fires)', async () => {
    const calls: string[] = [];
    const page = {
      evaluate: async (fn: unknown, arg: unknown) => {
        const a = arg as { kind: string };
        if (a.kind === 'hiddenCheck') {
          calls.push('hiddenCheck');
          return { present: true, hidden: false }; // a visible field
        }
        return null;
      },
      locator: (sel: string) => {
        calls.push(`locator ${sel.slice(0, 24)}`);
        return {
          count: async () => 1,
          first: () => ({
            count: async () => 1,
            click: async () => {},
            press: async () => {},
            fill: async (v: string) => void calls.push(`fill ${v.slice(0, 10)}`),
            pressSequentially: async (v: string) => void calls.push(`seq ${v.slice(0, 10)}`),
            evaluate: async () => 'input',
            getAttribute: async (n: string) => (n === 'type' ? 'text' : null)
          })
        };
      }
    };
    const res = await fillOne(page as never, 'candidate.name', 'Ada Lovelace');
    expect(res.ok).toBe(true);
    expect(calls.filter((c) => c.startsWith('fill') || c.startsWith('seq')).length).toBe(2); // clear-first + typed
    expect(calls.join('|')).not.toContain('nativeSet');
  });
});
