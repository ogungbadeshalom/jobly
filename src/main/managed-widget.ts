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

/** In-page: mark the visible widget companion of the scraped field id. The id
 * may be an ORPHAN question handle (Ashby's location: the scraped id is the
 * label's for-uuid and NO element carries it) — resolve via label[for] then.
 * Clears any previous mark first so the readback's marked-widget fallback can
 * never read a stale widget. */
export const MANAGED_WIDGET_SCRIPT = (a: { kind: string; id: string }): { marked: boolean } => {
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
  // At most one marked widget at a time — the readback's fallback reads it.
  document
    .querySelectorAll('[data-jobly-managed-target]')
    .forEach((stale) => stale.removeAttribute('data-jobly-managed-target'));
  const idEsc = a.id.replace(/"/g, '\\"');
  const sel = '[name="' + idEsc + '"], [id="' + idEsc + '"]';
  let el = document.querySelector(sel) as HTMLElement | null;
  if (!el) {
    // Orphan question handle: the id lives only on the question's <label for>.
    const label = document.querySelector('label[for="' + idEsc + '"]') as HTMLElement | null;
    if (!label) return { marked: false };
    el = label; // the container climb starts from the label
  } else if (!isHiddenEl(el)) {
    return { marked: false }; // a visible control — normal fill path
  }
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

/** In-page: the LIVE value of the currently marked managed widget (r20 #451 —
 * the drive must verify its value stuck on the real control). */
export const MANAGED_WIDGET_VERIFY_SCRIPT = (a: { kind: string }): { value: string } => {
  const w = document.querySelector('[data-jobly-managed-target="1"]') as
    | HTMLInputElement
    | null;
  return { value: w ? (w.value ?? '') : '' };
};

/** In-page: the geometric-visibility check for a scraped field handle —
 * r29 (#463): Recruitee's form renders every field 0×0 / offsetParent null
 * behind a display:none ANCESTOR (the fields' own style is visible), which
 * makes locator.fill wait for actionability and throw. The check reports the
 * measured hiding so the fill path can route to the native-setter commit. */
export const HIDDEN_FIELD_CHECK_SCRIPT = (a: {
  kind: string;
  sel: string;
}): { present: boolean; hidden: boolean } => {
  const el = document.querySelector(a.sel) as HTMLElement | null;
  if (!el) return { present: false, hidden: false };
  const r = el.getBoundingClientRect();
  return { present: true, hidden: r.width === 0 && r.height === 0 };
};

/** In-page: find the type-ahead dropdown option matching the typed value
 * (exact or prefix, case-insensitive) and CLICK it. One shot — the NODE side
 * polls this (an in-page busy-wait would freeze the page's main thread and
 * with it the dropdown's own rendering). r23 (#457 follow-ups): blind Enter
 * does not commit Ashby's combobox value — the matching option must be
 * selected. */
export const MANAGED_SELECT_SCRIPT = (a: {
  kind: string;
  value: string;
}): { found: boolean; optionText: string } => {
  const wanted = a.value.trim().toLowerCase();
  const nodes = Array.from(
    document.querySelectorAll(
      '[role=option], [role=listbox] li, [class*="option" i], [class*="autocomplete"] li, [class*="dropdown"] li, [class*="menu"] [class*="item" i]'
    )
  ) as HTMLElement[];
  for (const n of nodes) {
    const t = (n.textContent || '').trim().toLowerCase();
    if (!t) continue;
    if (t === wanted || t.startsWith(wanted)) {
      const r = n.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        n.click();
        return { found: true, optionText: (n.textContent || '').trim() };
      }
    }
  }
  return { found: false, optionText: '' };
};

/**
 * Drive a managed widget for the scraped field `id` when that id resolves to
 * a hidden/zero-size companion (or an orphan question handle). Tri-state:
 *  - 'ok'         — the drive ran AND the value stuck on the widget;
 *  - 'failed'     — the drive ran but the value did NOT stick (r24: report
 *                   this honestly — the ladder's rungs must not mask it);
 *  - 'not-marked' — no managed widget for this id; the caller's normal fill
 *                   path runs.
 * Never throws.
 */
export async function driveManagedWidget(
  page: ManagedWidgetPage,
  id: string,
  value: string,
  opts?: { selectPollMs?: number; verifyPollMs?: number }
): Promise<'ok' | 'failed' | 'not-marked'> {
  let marked = false;
  try {
    const r = (await page.evaluate(MANAGED_WIDGET_SCRIPT, {
      kind: 'managedMark',
      id
    })) as { marked?: boolean } | null;
    marked = r?.marked === true;
  } catch {
    return 'not-marked';
  }
  if (!marked) return 'not-marked';
  try {
    const widget = page.locator('[data-jobly-managed-target="1"]').first();
    await widget.click({ timeout: 5_000 });
    await widget.fill('');
    await widget.pressSequentially(value, { delay: 25 });
    // r23 (#457 follow-ups): Ashby's combobox is a TYPE-AHEAD — the value
    // only commits when the matching dropdown OPTION is selected; blind
    // Enter leaves the required location empty on the live form. Poll the
    // finder (node-side sleeps keep the page free to render the dropdown)
    // and click the match; fall back to Enter when no option appears.
    let selected = false;
    const selectDeadline = Date.now() + (opts?.selectPollMs ?? 3_000);
    while (Date.now() < selectDeadline) {
      const r = (await page.evaluate(MANAGED_SELECT_SCRIPT, {
        kind: 'managedSelect',
        value
      })) as { found?: boolean; optionText?: string } | null;
      if (r?.found) {
        selected = true;
        break;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    if (!selected) {
      await widget.press('Enter');
    }
    await page.evaluate(MANAGED_WIDGET_SYNC_SCRIPT, {
      kind: 'managedSync',
      sel: fieldSelector(id),
      value
    });
    // r20 (#451 companion) + r24: the drive must STICK — Ashby's controlled
    // combobox resets uncommitted text, and the option click can trigger a
    // re-render that REPLACES the combobox element (the mark attribute
    // vanishes). Verify by POLLING: re-mark when the mark vanished, wait for
    // the value to appear, re-commit once via the native setter + events.
    // Still empty → 'failed' (the honest report the caller must not mask).
    const verify = async (): Promise<string> => {
      const r = (await page.evaluate(MANAGED_WIDGET_VERIFY_SCRIPT, {
        kind: 'managedVerify'
      })) as { value?: string } | null;
      return (r?.value ?? '').trim();
    };
    const verifyDeadline = Date.now() + (opts?.verifyPollMs ?? 1_500);
    let stuck = false;
    let recommitted = false;
    while (Date.now() < verifyDeadline) {
      if ((await verify()) !== '') {
        stuck = true;
        break;
      }
      // The mark may have vanished with the element (re-render) — re-mark
      // and re-commit once, then keep polling.
      if (!recommitted) {
        recommitted = true;
        await page.evaluate(MANAGED_WIDGET_SCRIPT, { kind: 'managedMark', id });
        await page.evaluate(MANAGED_WIDGET_SYNC_SCRIPT, {
          kind: 'managedSync',
          sel: '[data-jobly-managed-target="1"]',
          value
        });
      }
      await new Promise((res) => setTimeout(res, 150));
    }
    return stuck ? 'ok' : 'failed';
  } catch {
    return 'failed';
  }
}

/** In-page: click the radio whose OPTION label matches the answer; report
 * whether a match was clicked AND whether it actually registered (checked) —
 * r18 measured one of three live choice groups flaking on the first click. */
export const RADIO_CLICK_SCRIPT = (a: {
  kind: string;
  qid: string;
  answer: string;
}): { clicked: boolean; checked: boolean } => {
  const qidEsc = a.qid.replace(/"/g, '\\"');
  const radios = [
    ...document.querySelectorAll('input[type=radio][name="' + qidEsc + '"]')
  ];
  for (const r of radios) {
    let labelText = (
      r.closest('label')?.innerText ||
      (r.id ? document.querySelector('label[for="' + r.id + '"]')?.innerText : '') ||
      ''
    ).trim();
    if (!labelText) {
      // Ashby anatomy (measured live via CDP, r20): the radios carry NO
      // <label> and value="on" for every option — the option text is a
      // sibling inside the option container. Climb from the radio up to 3
      // hops and take the first container whose text is short enough to be
      // one option (the whole question block would be far longer).
      // textContent fallback: JSDOM (tests) has no innerText.
      let hop = r.parentElement;
      for (let hops = 0; hop && hops < 3; hops++) {
        const t = ((hop as HTMLElement).innerText ?? hop.textContent ?? '').trim();
        if (t && t.length <= 140) {
          labelText = t;
          break;
        }
        hop = hop.parentElement;
      }
    }
    if (!labelText) labelText = r.value || '';
    if (labelText.toLowerCase() === a.answer.trim().toLowerCase()) {
      const input = r as HTMLInputElement;
      input.click();
      return { clicked: true, checked: input.checked };
    }
  }
  return { clicked: false, checked: false };
};

/**
 * r19 (#434): answer a choice group by CLICKING the matching radio — the
 * label-match route — verifying via `checked` and retrying with backoff.
 * Returns 'ok' when a radio was clicked AND reports checked; 'no-match' when
 * no option label matched the answer (retrying cannot match what is not
 * there); 'unregistered' when the click never registered after the retries.
 * `delay` is the backoff seam (realism's injected clock in production
 * callers; a real sleep otherwise).
 */
export async function driveRadioChoice(
  page: ManagedWidgetPage,
  id: string,
  value: string,
  delay?: (ms: number) => Promise<void>
): Promise<'ok' | 'no-match' | 'unregistered'> {
  const RETRIES = 3;
  const BACKOFF_MS = [250, 500, 1000];
  const sleep = delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < RETRIES; i++) {
    let r: { clicked: boolean; checked: boolean } | null = null;
    try {
      r = (await page.evaluate(RADIO_CLICK_SCRIPT, {
        kind: 'radioClick',
        qid: id,
        answer: value
      })) as { clicked: boolean; checked: boolean } | null;
    } catch {
      return 'no-match'; // no radio group resolved / evaluate refused
    }
    if (r && !r.clicked) {
      // No option matched the answer — retrying cannot match what is not
      // there; the caller fails with the honest reason.
      return 'no-match';
    }
    if (r && r.checked) return 'ok';
    if (i < RETRIES - 1) await sleep(BACKOFF_MS[i] ?? 1000);
  }
  return 'unregistered';
}

/** In-page: drive CHECKBOX(ES) belonging to the field id to the state the
 * answer expresses, by CLICKING the interactive handle — canary r7 (#463
 * defect C): the Radix checkboxes render as 0×0 hidden inputs whose styled
 * LABEL carries the interaction; the ladder's direct clicks never land.
 * The click goes to the LABEL first (closest label → label[for] → the
 * input), mirroring the radio label-match route, and the result is verified
 * via `checked` — never assumed.
 *
 * Match semantics:
 *  - MULTIPLE boxes share the field (a Radix checkbox group by name, or the
 *    sibling boxes of one question container): the answer matches the OPTION
 *    label — the same route as the radios (closest label → label[for] → the
 *    3-hop container climb for label-less Radix groups). No label matches →
 *    clicked:false (the honest no-match).
 *  - ONE box (a consent checkbox): the answer is the CHECK INTENT — a
 *    negative answer (no/false/off/decline) drives unchecked, anything else
 *    drives checked.
 * The state is TOGGLE-AWARE: a box already at the target state is left alone
 * (a blind click would flip it OFF). */
export const CHECKBOX_CLICK_SCRIPT = (a: {
  kind: string;
  qid: string;
  answer: string;
}): { clicked: boolean; checked: boolean } => {
  const expected = !/^(no|n|false|0|off|decline|declined)$/i.test(a.answer.trim());
  const qidEsc = a.qid.replace(/"/g, '\\"');
  const collect = (): HTMLInputElement[] => {
    const byId = document.getElementById(a.qid);
    const seed = byId instanceof HTMLInputElement && byId.type === 'checkbox' ? byId : null;
    if (seed) {
      // The seed expands to its GROUP: a named seed pulls every box sharing
      // the name (the Radix group anatomy — the scrape keys ONE box's id);
      // a nameless seed pulls its container's sibling boxes. A group keyed
      // by one member's id must still match by option label.
      if (seed.name) {
        const named = [
          ...document.querySelectorAll(
            'input[type=checkbox][name="' + seed.name.replace(/"/g, '\\"') + '"]'
          )
        ] as HTMLInputElement[];
        if (named.length > 0) return named;
      }
      const container = seed.closest('fieldset, .radix-field, form, div');
      const siblings = container
        ? ([...container.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[])
        : [];
      return siblings.length > 0 ? siblings : [seed];
    }
    const byName = [
      ...document.querySelectorAll('input[type=checkbox][name="' + qidEsc + '"]')
    ] as HTMLInputElement[];
    if (byName.length > 0) return byName;
    // The label[for] anatomy: the styled label exists but the input carries
    // a different id (Radix re-ids the hidden input).
    const label = document.querySelector('label[for="' + qidEsc + '"]');
    const controlled = label
      ? (label.control as Element | null)
      : null;
    if (controlled instanceof HTMLInputElement && controlled.type === 'checkbox') {
      return [controlled];
    }
    // The sibling-boxes anatomy: the checkboxes inside the question container
    // the label[for] belongs to.
    if (label) {
      const container = label.closest('fieldset, .radix-field, form, div');
      const siblings = container
        ? ([...container.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[])
        : [];
      if (siblings.length > 0) return siblings;
    }
    return [];
  };
  const labelTextOf = (box: HTMLInputElement): string => {
    const closest = box.closest('label');
    const forLabel = box.id ? document.querySelector('label[for="' + box.id + '"]') : null;
    let t = (
      closest?.innerText ??
      closest?.textContent ??
      forLabel?.innerText ??
      forLabel?.textContent ??
      ''
    ).trim();
    if (!t) {
      // The Radix label-less anatomy (measured r20 for radios, r7 for
      // checkboxes): the option text is a sibling inside the option
      // container — climb up to 3 hops and take the first short text.
      let hop = box.parentElement;
      for (let hops = 0; hop && hops < 3; hops++) {
        const text = ((hop as HTMLElement).innerText ?? hop.textContent ?? '').trim();
        if (text && text.length <= 140) {
          t = text;
          break;
        }
        hop = hop.parentElement;
      }
    }
    return t;
  };
  const boxes = collect();
  if (boxes.length === 0) return { clicked: false, checked: false };
  // The group: match by option label. The single box: the answer is intent.
  const targets =
    boxes.length === 1
      ? boxes
      : boxes.filter((b) => {
          const label = labelTextOf(b).toLowerCase();
          const answer = a.answer.trim().toLowerCase();
          return label === answer || label.includes(answer);
        });
  if (targets.length === 0) return { clicked: false, checked: false };
  let allAtTarget = true;
  for (const box of targets) {
    if (box.checked === expected) continue; // toggle-aware: never flip off
    const clickTarget =
      box.closest('label') ??
      (box.id ? document.querySelector('label[for="' + box.id + '"]') : null) ??
      box;
    (clickTarget as HTMLElement).click();
    if (box.checked !== expected) allAtTarget = false;
  }
  return { clicked: targets.length > 0, checked: allAtTarget };
};

/**
 * Canary r7 (#463 defect C): answer a CHECKBOX field by CLICKING the
 * interactive handle — the label-match route, mirroring driveRadioChoice —
 * verifying via `checked` and retrying with backoff. 'ok' when every target
 * box reports the requested state; 'no-match' when no box/label matched the
 * answer; 'unregistered' when the click never registered after the retries.
 */
export async function driveCheckboxChoice(
  page: ManagedWidgetPage,
  id: string,
  value: string,
  delay?: (ms: number) => Promise<void>
): Promise<'ok' | 'no-match' | 'unregistered'> {
  const RETRIES = 3;
  const BACKOFF_MS = [250, 500, 1000];
  const sleep = delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < RETRIES; i++) {
    let r: { clicked: boolean; checked: boolean } | null = null;
    try {
      r = (await page.evaluate(CHECKBOX_CLICK_SCRIPT, {
        kind: 'checkboxClick',
        qid: id,
        answer: value
      })) as { clicked: boolean; checked: boolean } | null;
    } catch {
      return 'no-match'; // no checkbox resolved / evaluate refused
    }
    if (r && !r.clicked) {
      // No box matched the answer — retrying cannot match what is not there.
      return 'no-match';
    }
    if (r && r.checked) return 'ok';
    if (i < RETRIES - 1) await sleep(BACKOFF_MS[i] ?? 1000);
  }
  return 'unregistered';
}
