/**
 * Issue #109 — formless scraping.
 *
 * Workday's real apply form is ~20 bare React inputs with NO <form> element.
 * The old scrapeFields evaluator hard-required `document.querySelector('form')`
 * and failed with "no form found on page" on such pages.
 *
 * collectFields(doc) gathers input/textarea/select from a document, preferring
 * a <form> when one exists (regression-safe: Greenhouse/iCIMS paths keep their
 * form-scoped results) but falling back to document-wide collection when none
 * does. It runs inside page.evaluate in production and directly against a
 * jsdom document in tests — pure DOM, no Playwright types.
 *
 * Issue #432 (e2e-qa r16): Ashby screening questions rendered at the review
 * gate as "field 4" / "Yes" / "No" / "Doesn't apply" — generated ids and
 * answer-option values instead of question text. Two scrape-side rules fix
 * the labels at the source:
 *  - A radio group (N radios sharing one name — Ashby's yes/no screening
 *    questions) collapses to ONE field: the QUESTION text (fieldset legend,
 *    or the group's non-option label / aria-label) becomes the label and the
 *    option texts land on `options` — option values are choices, never
 *    questions.
 *  - A control with no name and no id (Ashby's location combobox) resolves
 *    its question from an orphan `<label for="<question-uuid>">` — a label
 *    whose `for` points at no element — and takes that uuid as its stable
 *    handle instead of the useless "field_N".
 */

/** Field shape mirrors field-mapping's FormField (structurally compatible). */
export interface CollectedField {
  id: string;
  label: string;
  nameAttr: string;
  type: string;
  required: boolean;
  options?: string[];
  /** Issue #123: OTP-detection hints (placeholder/aria/inputmode/maxlength). */
  placeholder?: string;
  ariaLabel?: string;
  inputMode?: string;
  maxLength?: string;
}

/** What one scope's collection yields. */
export interface CollectResult {
  ok: boolean;
  fields: CollectedField[];
  submitText: string;
}

/**
 * In-page field collector. No <form> requirement: when a form exists its
 * controls win; otherwise all document controls are collected.
 *
 * FULLY SELF-CONTAINED: production calls it as page.evaluate(collectFields),
 * and Playwright serializes the function source — it must not reference any
 * module-scope identifier (helpers are inlined below).
 */
export function collectFields(doc: Document): CollectResult {
  /** CSS escape, inlined for page.evaluate serialization. */
  const cssEscape = (value: string): string =>
    value.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
  const form = doc.querySelector('form');
  const scope: ParentNode = form ?? doc;
  // Consent/cookie widgets (OneTrust etc.) are NOT application fields — they
  // masked ADP's real apply form during live verification (issue #109).
  const CONSENT = /onetrust|ot-group-id|ot-allow|ot-do-not|cookieconsent/i;
  const controls = Array.from(scope.querySelectorAll('input, textarea, select')).filter(
    (el) => !CONSENT.test(el.id) && !CONSENT.test(el.getAttribute('name') ?? '')
  );

  /**
   * Climb from a control toward the question container collecting the
   * QUESTION label (never an option label). Bounded at 6 hops.
   *  - `optionIds`: ids of the group's radios — a label[for] pointing at one
   *    is an OPTION label (skip). Null = not a radio-group climb.
   *  - A label resolving (getElementById) to a real element belongs to that
   *    element — it can only be another control's label, not this control's
   *    question (this control's own label/for matches were already consumed).
   */
  const questionLabelFrom = (
    start: Element,
    optionIds: string[] | null
  ): { text: string; forId: string | null } | null => {
    let cur: ParentNode | null = start.parentElement;
    for (let hops = 0; cur && hops < 6; hops++) {
      const el = cur as Element;
      if (el.tagName === 'FIELDSET') {
        const legend = el.querySelector('legend');
        const lt = legend ? (legend.textContent || '').trim() : '';
        if (lt) return { text: lt, forId: null };
      }
      const labels =
        el.tagName === 'LABEL'
          ? [el as HTMLLabelElement]
          : Array.from(el.querySelectorAll('label'));
      for (const l of labels) {
        const forId = l.getAttribute('for');
        if (optionIds && forId && optionIds.includes(forId)) continue; // option label
        if (l.querySelector('input[type="radio"], input[type="checkbox"]')) continue; // wraps an option control
        if (optionIds === null && l.querySelector('input, textarea, select')) continue; // wraps another control
        if (forId && doc.getElementById(forId)) continue; // resolves to a real control — not an orphan question label
        const t = (l.textContent || '').trim();
        if (t) return { text: t, forId };
      }
      cur = el.parentElement;
    }
    return null;
  };

  /** One radio's option text (label[for] → wrapping label → aria-label). */
  const optionTextFor = (radio: Element): string => {
    const forLabel = radio.id
      ? doc.querySelector('label[for="' + cssEscape(radio.id) + '"]')
      : null;
    const wrapped = radio.closest('label');
    const aria = radio.getAttribute('aria-label');
    const text = forLabel
      ? (forLabel.textContent || '').trim()
      : wrapped
        ? (wrapped.textContent || '').trim()
        : (aria || '').trim();
    return text;
  };

  const fields: CollectedField[] = [];
  const groupedRadios = new Set<Element>();
  for (const el of controls) {
    if (groupedRadios.has(el)) continue; // collapsed into its group earlier
    const typeAttr = (el.getAttribute('type') || 'text').toLowerCase();
    const input = el as HTMLInputElement;
    if (typeAttr === 'hidden' || typeAttr === 'submit' || typeAttr === 'button') continue;

    // ── Issue #432: radio groups collapse to ONE question field ──
    if (typeAttr === 'radio') {
      const groupName = el.getAttribute('name') || el.id || '';
      const group =
        groupName !== ''
          ? controls.filter(
              (c) =>
                (c.getAttribute('type') || '').toLowerCase() === 'radio' &&
                (c.getAttribute('name') || c.id || '') === groupName
            )
          : [el];
      for (const r of group) groupedRadios.add(r);
      const optionIds = group
        .map((r) => r.id)
        .filter((v): v is string => !!v);
      const options = group.map((r) => optionTextFor(r)).filter((t) => t !== '');
      const question = questionLabelFrom(el, optionIds);
      fields.push({
        id: groupName || 'field_' + fields.length,
        label: question ? question.text : '',
        nameAttr: el.getAttribute('name') || '',
        type: 'checkbox', // legacy convention: radio/checkbox both collect as 'checkbox'
        required: group.some(
          (r) => (r as HTMLInputElement).required || !!r.getAttribute('aria-required')
        ),
        options: options.length > 0 ? options : undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined
      });
      continue;
    }

    let type = 'text';
    if (el.tagName === 'TEXTAREA') type = 'textarea';
    else if (el.tagName === 'SELECT') type = 'select';
    else if (typeAttr === 'checkbox') type = 'checkbox';
    else if (typeAttr === 'file') type = 'file';
    else if (typeAttr === 'email') type = 'email';
    else if (typeAttr === 'tel') type = 'tel';
    else if (typeAttr === 'url') type = 'url';
    const labelFor = el.id
      ? doc.querySelector('label[for="' + cssEscape(el.id) + '"]')
      : null;
    let label = labelFor
      ? (labelFor.textContent || '').trim()
      : el.closest('label')
        ? (el.closest('label')!.textContent || '').trim()
        : '';
    let id = input.name || el.id || '';
    // Issue #432: no label element association → aria-label / aria-labelledby.
    if (label === '') {
      const ariaLabelledby = el.getAttribute('aria-labelledby');
      const byId = ariaLabelledby
        ? ariaLabelledby
            .split(/\s+/)
            .map((rid) => doc.getElementById(rid))
            .filter(Boolean)
            .map((n) => ((n as HTMLElement).textContent || '').trim())
            .filter((t) => t !== '')
            .join(' ')
        : '';
      label = (byId || el.getAttribute('aria-label') || '').trim();
    }
    // Issue #432: nameless/idless widgets (Ashby's location combobox) take
    // the orphan question label's `for` uuid as their stable handle, and its
    // text as the question when nothing else supplied one.
    if (id === '') {
      const orphan = questionLabelFrom(el, null);
      if (orphan) {
        id = orphan.forId || 'field_' + fields.length;
        if (label === '') label = orphan.text;
      }
    }
    if (id === '') id = 'field_' + fields.length;
    fields.push({
      id,
      label,
      nameAttr: el.getAttribute('name') || '',
      type,
      required: input.required || !!el.getAttribute('aria-required'),
      // Issue #123: OTP-detection hints — captured only when present so an
      // absent attribute never masquerades as an empty-string match.
      placeholder: el.getAttribute('placeholder') || undefined,
      ariaLabel: el.getAttribute('aria-label') || undefined,
      inputMode: el.getAttribute('inputmode') || undefined,
      maxLength: el.getAttribute('maxlength') || undefined,
      options:
        el.tagName === 'SELECT'
          ? Array.from((el as HTMLSelectElement).options).map((o) => o.textContent!.trim())
          : undefined
    });
  }
  return {
    ok: fields.length > 0,
    fields,
    submitText:
      ((form ?? doc).querySelector('[type=submit], button') as HTMLElement | null)
        ?.textContent || ''
  };
}
