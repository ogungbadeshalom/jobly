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
  const fields: CollectedField[] = [];
  for (const el of controls) {
    const typeAttr = (el.getAttribute('type') || 'text').toLowerCase();
    const input = el as HTMLInputElement;
    if (typeAttr === 'hidden' || typeAttr === 'submit' || typeAttr === 'button') continue;
    let type = 'text';
    if (el.tagName === 'TEXTAREA') type = 'textarea';
    else if (el.tagName === 'SELECT') type = 'select';
    else if (typeAttr === 'checkbox' || typeAttr === 'radio') type = 'checkbox';
    else if (typeAttr === 'file') type = 'file';
    else if (typeAttr === 'email') type = 'email';
    else if (typeAttr === 'tel') type = 'tel';
    else if (typeAttr === 'url') type = 'url';
    const labelFor = el.id
      ? doc.querySelector('label[for="' + cssEscape(el.id) + '"]')
      : null;
    const label = labelFor
      ? (labelFor.textContent || '').trim()
      : el.closest('label')
        ? (el.closest('label')!.textContent || '').trim()
        : '';
    fields.push({
      id: input.name || el.id || 'field_' + fields.length,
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
