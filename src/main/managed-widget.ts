/**
 * r18 (#434 gap 3) — managed form widgets.
 *
 * Ashby's location question is the live case: the scrape keys the field by a
 * HIDDEN companion input (`_systemfield_location`), while the visible control
 * is a nameless `input[role=combobox]` autocomplete inside the same field
 * container. The fill ladder can neither fill a hidden input (Playwright
 * refuses: "cannot fill a hidden input") nor reach the nameless widget by the
 * scraped id — every Ashby form with a location question ended needs-human.
 *
 * driveManagedWidget(page, id, value):
 *  1. mark the visible widget in the hidden companion's field container
 *     (data-jobly-managed-target="1"),
 *  2. drive it like a human — click → clear → per-char type → Enter (the
 *     same recipe as the Workday combobox; per-character typing per the r17
 *     owner directive),
 *  3. mirror the value into the hidden companion via the native setter +
 *     input/change/blur (the same consumption path the captcha token uses),
 *     so the app binding — and the DOM-readback verdict — see the value.
 *
 * Both in-page scripts are FULLY SELF-CONTAINED (page.evaluate serializes
 * their source). Node-side helpers are minimal and dependency-free so the
 * driver, the readback ladder, and the tests share one implementation.
 */

import { fieldSelector } from './field-selector';

/** Minimal page surface the drive needs (DriverPage satisfies it). */
export interface ManagedWidgetPage {
  evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
  locator: (sel: string) => {
    count(): Promise<number>;
    first(): {
      click(opts?: { timeout?: number }): Promise<unknown>;
      fill(v: string): Promise<unknown>;
      pressSequentially(v: string, opts?: { delay?: number }): Promise<unknown>;
      press(key: string): Promise<unknown>;
    };
  };
}

/** In-page: mark the visible widget companion of the id's control. */
export const MANAGED_WIDGET_SCRIPT = (a: { kind: string; sel: string }): { marked: boolean } => {
  const isHiddenEl = (c: Element): boolean => {
    const t = (c.getAttribute('type') || '').toLowerCase();
    if (t === 'hidden' || c.hasAttribute('hidden')) return true;
    try {
      const view = (c as HTMLElement).ownerDocument?.defaultView;
      const cs = view ? view.getComputedStyle(c) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
    } catch {
      // computed style is best-effort; attribute checks above already cover
      // the real hidden cases
    }
    return false;
  };
  const el = document.querySelector(a.sel) as HTMLElement | null;
  if (!el) return { marked: false };
  // Hidden = type/attribute/computed-style — never a rect probe (zero rects
  // are ambiguous between jsdom test documents and real display:none).
  if (!isHiddenEl(el)) return { marked: false }; // a visible control — normal fill path
  let cur: ParentNode | null = el.parentElement;
  for (let hops = 0; cur && hops < 6; hops++) {
    const container = cur as Element;
    const candidates = Array.from(container.querySelectorAll('input, textarea')).filter(
      (c) => c !== el && !isHiddenEl(c)
    );
    const widget =
      candidates.find((c) => c.getAttribute('role') === 'combobox') ??
      candidates.find((c) =>
        /autocomplete|combobox/i.test(
          typeof c.className === 'string' ? c.className : (c.getAttribute('class') ?? '')
        )
      ) ??
      candidates[0];
    if (widget) {
      widget.setAttribute('data-jobly-managed-target', '1');
      return { marked: true };
    }
    cur = container.parentElement;
  }
  return { marked: false };
};

/** In-page: mirror the driven value into the hidden companion (native setter +
 * input/change/blur — React/Angular bindings see it, same as the readback's
 * native-setter rung). */
export const MANAGED_WIDGET_SYNC_SCRIPT = (a: {
  kind: string;
  sel: string;
  value: string;
}): boolean => {
  const el = document.querySelector(a.sel) as HTMLInputElement | null;
  if (!el) return false;
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (!desc?.set) return false;
  desc.set.call(el, a.value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
  return true;
};

/**
 * Drive a managed widget for the scraped field `id` when that id resolves to
 * a hidden/zero-size companion. Returns true ONLY when the drive ran — the
 * caller treats false as "normal fill path". Never throws: a managed-widget
 * attempt that fails mid-drive reports false so the caller's normal ladder
 * still runs.
 */
export async function driveManagedWidget(
  page: ManagedWidgetPage,
  id: string,
  value: string
): Promise<boolean> {
  let marked = false;
  try {
    const r = (await page.evaluate(MANAGED_WIDGET_SCRIPT, {
      kind: 'managedMark',
      sel: fieldSelector(id)
    })) as { marked?: boolean } | null;
    marked = r?.marked === true;
  } catch {
    return false;
  }
  if (!marked) return false;
  try {
    const widget = page.locator('[data-jobly-managed-target="1"]').first();
    await widget.click({ timeout: 5_000 });
    await widget.fill('');
    await widget.pressSequentially(value, { delay: 25 });
    await widget.press('Enter');
    await page.evaluate(MANAGED_WIDGET_SYNC_SCRIPT, {
      kind: 'managedSync',
      sel: fieldSelector(id),
      value
    });
    return true;
  } catch {
    return false;
  }
}
