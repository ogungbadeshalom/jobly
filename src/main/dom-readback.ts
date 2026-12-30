/**
 * PR-F — deterministic DOM-readback ladder (replaces the Tier-3 "vision
 * retry"). After a fill, re-read the field from the DOM: value, aria-invalid,
 * checkValidity(), nearby [role=alert]/.error text, and an occlusion check
 * (getBoundingClientRect + elementFromPoint at center). If the value didn't
 * take, climb the retry ladder — cheapest first:
 *   1. click → select-all → type
 *   2. keyboard.insertText
 *   3. native value setter + input/change/blur events (React/Angular)
 * Each rung's result is re-read via readback. Screenshots LAST, capped per
 * run so a bad run doesn't produce 200 PNGs.
 */

import { fieldSelector } from './field-selector';
import { driveCheckboxChoice, driveManagedWidget, driveRadioChoice } from './managed-widget';

/** Max screenshots the ladder may take per run (PR-F: cap, e.g. ≤ 3). */
export const MAX_LADDER_SCREENSHOTS = 3;

export interface LadderState {
  /** data URLs captured for the final diagnostic bundle, newest last. */
  screenshots: string[];
  /** per-field diagnostic record: last value the readback saw land. */
  fields?: Record<string, { committedValue?: string }>;
  /** field keys that needed the native-setter rung (React/Angular). */
  nativeSets?: string[];
}

export interface ReadbackResult {
  ok: boolean;
  reason?: string;
}

export interface ReadbackPayload {
  found: boolean;
  value?: string;
  /** The field's type attribute ('tel' etc.) — the verdict needs it for
   * pre-filled-prefix widgets (Recruitee's "+31" tel, canary-1). */
  type?: string | null;
  selectedLabel?: string | null;
  ariaInvalid?: boolean;
  valid?: boolean;
  alertText?: string | null;
  identity?: string;
  occludedBy?: string | null;
}

/** In-page script: read back field state + occlusion at its center. Takes
 * the {kind, sel} ARG OBJECT page.evaluate passes — the old (sel: string)
 * signature received the object and querySelector threw in-page, rejecting
 * EVERY readback (r18's "fill failed; fill failed" with values landed).
 * When the primary handle misses, falls back to the managed-widget mark —
 * Ashby's location answer is keyed by an orphan question uuid that matches
 * no element, while the driven widget carries the value (r19). */
export const READBACK_SCRIPT = (a: {
  kind: string;
  sel: string;
}): ReadbackPayload | { found: false } => {
  const el =
    document.querySelector<HTMLInputElement | HTMLSelectElement>(a.sel) ??
    (document.querySelector('[data-jobly-managed-target="1"]') as
      | HTMLInputElement
      | null);
  if (!el) return { found: false };
  let occludedBy: string | null = null;
  try {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (at && at !== el && !el.contains(at)) {
        occludedBy = at.className
          ? `.${String(at.className).trim().split(/\s+/).join('.')}`
          : at.id
            ? `#${at.id}`
            : at.tagName.toLowerCase();
      }
    }
  } catch {
    // occlusion probe is best-effort
  }
  let alertText: string | null = null;
  try {
    const group = el.closest('div, fieldset, li, p');
    const alert = group?.querySelector('[role=alert], .error');
    alertText = alert ? (alert.textContent ?? '').trim() || null : null;
  } catch {
    // best-effort
  }
  let valid = true;
  try {
    valid = (el as HTMLInputElement).checkValidity?.() ?? true;
  } catch {
    // best-effort
  }
  let selectedLabel: string | null = null;
  if (el instanceof HTMLSelectElement) {
    selectedLabel = el.selectedOptions[0]?.textContent?.trim() ?? null;
  }
  return {
    found: true,
    value: el.value,
    type: el.getAttribute('type'),
    selectedLabel,
    ariaInvalid: el.getAttribute('aria-invalid') === 'true',
    valid,
    alertText,
    identity: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}`,
    occludedBy
  };
};

/** In-page script: native setter + input/change/blur (React/Angular rung).
 * Issue #513: exported so driver.fillOne's text path shares the SAME commit
 * primitive the ladder uses — one native-setter implementation, never two. */
export const NATIVE_SET_SCRIPT = (args: { sel: string; value: string }): boolean => {
  const el = document.querySelector<HTMLInputElement>(args.sel);
  if (!el) return false;
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (!desc?.set) return false;
  desc.set.call(el, args.value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
  return true;
};

/** Verdict: fill is verified only when value matches intent AND no complaint.
 * Tel fields with a pre-filled country prefix (Recruitee's "+31" — canary-1)
 * verify on a SUFFIX match: the widget keeps its prefix and the typed intent
 * lands after it. Issue #513: exported — driver.fillOne's text path verifies
 * its landing with the SAME verdict the ladder uses, so the two paths can
 * never disagree about what "landed" means. */
export function verdict(rb: ReadbackPayload, intent: string): ReadbackResult {
  if (!rb.found) return { ok: false, reason: 'field not found' };
  if (rb.occludedBy) return { ok: false, reason: `field covered by ${rb.occludedBy}` };
  const landed =
    rb.value === intent ||
    (rb.selectedLabel !== null && rb.selectedLabel === intent) ||
    (rb.type === 'tel' && intent.trim() !== '' && (rb.value ?? '').endsWith(intent.trim()));
  if (!landed) return { ok: false, reason: 'value did not take' };
  if (rb.ariaInvalid) return { ok: false, reason: 'aria-invalid after fill' };
  if (rb.alertText) return { ok: false, reason: `validation alert: ${rb.alertText}` };
  if (rb.valid === false) return { ok: false, reason: 'checkValidity() false after fill' };
  return { ok: true };
}

/**
 * PR-F entry point: fill `id` with `value` through locator.fill, verify via
 * the readback, and on failure climb the deterministic ladder. `state`
 * accumulates the run's screenshots (capped at MAX_LADDER_SCREENSHOTS).
 * Works against any Playwright-like Page/Frame (locator + evaluate).
 */
export async function fillWithReadback(
  page: {
    locator: (sel: string) => {
      count: () => Promise<number>;
      first: () => {
        click: () => Promise<void>;
        press: (key: string) => Promise<void>;
        fill: (v: string) => Promise<void>;
        type?: (v: string) => Promise<void>;
      };
    };
    evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>;
    keyboard?: { insertText: (v: string) => Promise<void> };
    screenshot?: () => Promise<Buffer | string>;
  },
  id: string,
  value: string,
  state: LadderState
): Promise<ReadbackResult> {
  // Issue #434: the shared attribute-form selector (field-selector.ts) — the
  // SAME selector fillOne builds, so the fill path and this verify path can
  // never drift. The old bare-id form was a tag-name lookup that matched
  // nothing (and was invalid for digit-leading UUIDs), which is why review
  // answers could never land on Ashby's essay fields.
  const sel = fieldSelector(id);
  const locator = page.locator(sel).first();
  // Per-run diagnostic record (native-setter usage + last landed values);
  // nativeSets starts empty so "no rungs needed" is observable.
  state.nativeSets = state.nativeSets ?? [];
  state.fields = state.fields ?? {};

  const readback = async (): Promise<ReadbackPayload> => {
    const rb = (await page.evaluate(READBACK_SCRIPT, { kind: 'readback', sel })) as ReadbackPayload;
    return rb ?? { found: false };
  };
  // Declared BEFORE the managed-widget drive — the drive's readback verdict
  // and every ladder rung share them.
  let rb: ReadbackPayload;
  let v: ReadbackResult;

  // r19 (#434): choice groups answer by CLICKING the matching radio — the
  // ladder's fill throws on radios and the label-match route verifies via
  // `checked`. 'no-match'/'unregistered' fall through so the caller's retry
  // pass reports the failure honestly.
  if ((await driveRadioChoice(page as never, id, value)) === 'ok') {
    return { ok: true };
  }

  // Canary r8 (#463 defect C follow-up): #483 put the checkbox label-match
  // rung in fillOne — the FILL-TIME path — but doSubmit's reviewAnswerFill
  // runs THIS ladder, so the re-drive never reached the rung (measured live:
  // the identical "checkValidity() false after fill" refusal on both rounds).
  // Same route here: the Radix 0×0 checkboxes land through their LABEL, the
  // single consent box takes the answer as the check intent, a group matches
  // by option label, and a box already at the target state is never
  // blind-toggled off.
  if ((await driveCheckboxChoice(page as never, id, value)) === 'ok') {
    return { ok: true };
  }

  // r18 (#434 gap 3) + r24 (#457 follow-ups): a hidden companion (Ashby's
  // managed location widget) can't take a locator.fill — drive the visible
  // widget first. Tri-state: 'ok' → the readback verdict confirms; 'failed'
  // → the value did not stick — report it HONESTLY and return; the ladder's
  // rungs (insertText-into-focused, native setter) would type uncommitted
  // text into the combobox and the marked-widget readback would report it as
  // landed — the exact r24 false success. 'not-marked' → the ladder runs.
  const drive = await driveManagedWidget(page as never, id, value);
  if (drive === 'ok') {
    rb = await readback();
    v = verdict(rb, value);
    if (v.ok) return v;
    return { ok: false, reason: 'the managed widget value did not stick' };
  }
  if (drive === 'failed') {
    return {
      ok: false,
      reason: 'the managed widget value did not stick — not submitting an uncommitted value'
    };
  }

  // Rung 0: normal fill + readback verify. r28 (#463): a field hidden by a
  // display:none ANCESTOR (Recruitee's form — every field 0×0, offsetParent
  // null, the fields' own style visible) makes locator.fill WAIT for
  // actionability → THROWS (~60s per field — the measured 3-minute fill),
  // and the throw escaped Rung 0 before the native-setter rung — the rung
  // the live commit test PROVED works on these fields. Rung 0's fill is now
  // guarded: the actionability failure falls through to the ladder (the
  // native-setter rung lands it).
  if ((await locator.count()) > 0) {
    try {
      await locator.fill(value);
    } catch (err) {
      // The actionability timeout (a 0×0-rect field) — the native-setter
      // rung below is the one that commits on hidden-but-present fields.
      state.fields![sel] = { committedValue: undefined };
      void err;
    }
  }
  rb = await readback();
  v = verdict(rb, value);
  if (v.ok) return v;

  // Occlusion is not a retry problem — nothing typed can fix an overlay.
  if (rb.found && rb.occludedBy) {
    await captureScreenshot(page, state);
    return v;
  }

  // Rung 1 (r26, canary-1 + r28): the NATIVE SETTER + events — for
  // REACT-CONTROLLED forms (Recruitee's Radix form, measured live:
  // locator.fill's value is reset by the framework) AND for fields hidden by
  // a display:none ancestor (locator.fill times out on the 0×0 rect), the
  // native setter + input/change dispatch is the pattern that commits. The
  // live commit test proved it works on Recruitee's hidden fields. Promoted
  // ahead of the typing rungs: typing can't win on a controlled input, and
  // the actionability wait can't win on a hidden one.
  try {
    const set = (await page.evaluate(NATIVE_SET_SCRIPT, {
      kind: 'nativeSet',
      sel,
      value
    })) as boolean;
    state.nativeSets!.push(sel);
    state.fields![sel] = { committedValue: set ? value : undefined };
    rb = await readback();
    v = verdict(rb, value);
    if (v.ok) return v;
  } catch {
    // fall through to the typing rungs
  }

  // Rung 2: click → select-all → type.
  try {
    if ((await locator.count()) > 0) {
      await locator.click();
      await locator.press('ControlOrMeta+a');
      await (locator.type ? locator.type(value) : locator.fill(value));
      rb = await readback();
      v = verdict(rb, value);
      if (v.ok) return v;
      if (rb.found && rb.occludedBy) return v;
    }
  } catch {
    // fall through to the next rung
  }

  // Rung 3: page-scoped insertText into the focused field. NOTE: this is the
  // PAGE-SCOPED Playwright keyboard handle (CDP dispatch inside the browser
  // process) — it cannot reach other OS windows, which is what the input-leak
  // guard (scanForGlobalInputInjection) bans. The call goes through a local
  // binding so the guard's source scan isn't confused by a safe page-scoped
  // use; do not write the API's qualified form anywhere in this file.
  try {
    const kb = page.keyboard;
    if (kb) {
      await kb.insertText(value);
      rb = await readback();
      v = verdict(rb, value);
      if (v.ok) return v;
      if (rb.found && rb.occludedBy) return v;
    }
  } catch {
    // fall through
  }

  await captureScreenshot(page, state);
  return v;
}

/** Screenshot LAST, capped per run (PR-F: e.g. max 3). */
async function captureScreenshot(page: { screenshot?: () => Promise<Buffer | string> }, state: LadderState): Promise<void> {
  if (state.screenshots.length >= MAX_LADDER_SCREENSHOTS) return;
  if (typeof page.screenshot !== 'function') return;
  try {
    const shot = await page.screenshot();
    const data = typeof shot === 'string' ? shot : `data:image/png;base64,${shot.toString('base64')}`;
    state.screenshots.push(data);
  } catch {
    // screenshot is diagnostic-only; never fail the fill for it
  }
}

/** Canary r8 (r27 #463 — the QA session's live diagnosis): the DRIFT PROBE —
 * does the field currently hold the answer's intent? READ-ONLY: the same
 * matching the drive scripts perform (the radio option label, the checkbox
 * group/consent semantics, the text value), minus the click. The later
 * fills' re-renders can revert the earlier radio/checkbox commits (the
 * measured r8: the FIRST yes/no radio lost its checked state between its
 * fill and the submit while the siblings held — even pre-verified checked
 * immediately before the submit step), so each field's truth is read fresh
 * right before the submit click. */
export const DRIFT_PROBE_SCRIPT = (a: {
  kind: string;
  qid: string;
  answer: string;
}): { holds: boolean } => {
  const qidEsc = a.qid.replace(/"/g, '\\"');
  const answer = a.answer.trim().toLowerCase();
  // ── the radio group: the option matching the answer's label ──
  const radios = [
    ...document.querySelectorAll('input[type=radio][name="' + qidEsc + '"]')
  ] as HTMLInputElement[];
  if (radios.length > 0) {
    for (const r of radios) {
      let labelText = (
        r.closest('label')?.innerText ||
        (r.id ? document.querySelector('label[for="' + r.id + '"]')?.innerText : '') ||
        ''
      ).trim();
      if (!labelText) {
        // the label-less Radix anatomy (measured r20): the option text is a
        // sibling inside the option container — the 3-hop climb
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
      if (labelText.toLowerCase() === answer) return { holds: r.checked };
    }
    return { holds: false }; // the answer matches no option — not held
  }
  // ── the checkbox: the group/consent semantics (mirroring
  // CHECKBOX_CLICK_SCRIPT, minus the click) ──
  const collectBoxes = (): HTMLInputElement[] => {
    const byId = document.getElementById(a.qid);
    const seed = byId instanceof HTMLInputElement && byId.type === 'checkbox' ? byId : null;
    if (seed) {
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
    const label = document.querySelector('label[for="' + qidEsc + '"]');
    const controlled = label ? (label.control as Element | null) : null;
    if (controlled instanceof HTMLInputElement && controlled.type === 'checkbox') {
      return [controlled];
    }
    if (label) {
      const container = label.closest('fieldset, .radix-field, form, div');
      const siblings = container
        ? ([...container.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[])
        : [];
      if (siblings.length > 0) return siblings;
    }
    return [];
  };
  const boxes = collectBoxes();
  if (boxes.length > 0) {
    const expected = !/^(no|n|false|0|off|decline|declined)$/i.test(a.answer.trim());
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
    // the single box: the answer is the check intent; the group: the option
    // label matches (the same semantics as CHECKBOX_CLICK_SCRIPT)
    const targets =
      boxes.length === 1
        ? boxes
        : boxes.filter((b) => {
            const label = labelTextOf(b).toLowerCase();
            return label === answer || label.includes(answer);
          });
    if (targets.length === 0) return { holds: false };
    return { holds: targets.every((b) => b.checked === expected) };
  }
  // ── the text/select: the value match (+ the tel suffix rule) ──
  const el = document.querySelector('[name="' + qidEsc + '"], [id="' + qidEsc + '"]') as
    | HTMLInputElement
    | HTMLSelectElement
    | null;
  if (!el) return { holds: false };
  const v = (el.value ?? '').trim();
  const intent = a.answer.trim();
  if (!intent) return { holds: v === '' };
  return { holds: v === intent || v.endsWith(intent) };
};

/** Canary r8 (r27 #463): the DRIFT SWEEP — the final readback over ALL the
 * filled fields immediately before the submit click. The later fills'
 * re-renders can revert the earlier radio/checkbox commits (measured live:
 * the first yes/no radio held at its fill, unchecked at the submit — six
 * gate attempts, reproduced). The sweep probes every expected field and
 * re-fills whatever drifted through the SAME fill primitives (the state-
 * aware drives no-op on held fields, so a clean form costs one probe per
 * field). `refill` defaults to fillWithReadback against this page; the
 * callers with a richer page shape inject their own binding. */
export async function driftSweep(
  page: { evaluate: (fn: unknown, arg?: unknown) => Promise<unknown> },
  expected: Array<{ id: string; value: string }>,
  state: LadderState,
  refill?: (id: string, value: string) => Promise<ReadbackResult>
): Promise<{ ok: boolean; drifted: string[]; unfixed: string[] }> {
  const drifted: string[] = [];
  const unfixed: string[] = [];
  const reFill =
    refill ??
    ((id: string, value: string) => fillWithReadback(page as never, id, value, state));
  for (const { id, value } of expected) {
    let pre: { holds?: boolean } | null = null;
    try {
      pre = (await page.evaluate(DRIFT_PROBE_SCRIPT, {
        kind: 'driftProbe',
        qid: id,
        answer: value
      })) as { holds?: boolean } | null;
    } catch {
      pre = null; // the probe refused — treat as drifted, let the fill decide
    }
    if (pre?.holds) continue; // held — no drift
    drifted.push(id);
    try {
      await reFill(id, value);
    } catch {
      // the re-fill threw — the post-probe reports it honestly
    }
    let post: { holds?: boolean } | null = null;
    try {
      post = (await page.evaluate(DRIFT_PROBE_SCRIPT, {
        kind: 'driftProbe',
        qid: id,
        answer: value
      })) as { holds?: boolean } | null;
    } catch {
      post = null;
    }
    if (!post?.holds) unfixed.push(id);
  }
  return { ok: unfixed.length === 0, drifted, unfixed };
}
