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
 * Issue #431 — non-application forms. Job boards embed newsletter/subscribe/
 * search/login <form>s that scrape perfectly (one email input) but are NOT
 * applications — the r16 live run filled arbeitnow's newsletter box with the
 * user's email because the first <form> "won". collectFields now classifies
 * each <form> and only ever returns an APPLICATION form; when a page carries
 * both a widget form and the application form, the application form wins; a
 * page whose ONLY forms are widgets is rejected outright (ok:false + error)
 * so the apply agent keeps following the Apply CTA instead.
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
  /**
   * Item 3: the Workday semantic contract — the element's
   * data-automation-id, or the closest data-metadata-id when the element
   * carries only a GENERIC wrapper id (Workday nests the real input inside
   * [data-automation-id="textInput"][data-metadata-id="…"] >
   * input[data-automation-id="textInputBox"]). Null when neither exists.
   */
  automationId?: string | null;
}

/** What one scope's collection yields. */
export interface CollectResult {
  ok: boolean;
  fields: CollectedField[];
  submitText: string;
  /** Issue #431: present when ok:false because every <form> was a widget. */
  error?: string;
}

/** The verdict collectFields returns for a widget-only page. */
export const NON_APPLICATION_FORM_ERROR =
  'non-application form on page (newsletter/subscribe/search/login widget)';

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

  // Consent/cookie widgets (OneTrust etc.) are NOT application fields — they
  // masked ADP's real apply form during live verification (issue #109).
  const CONSENT = /onetrust|ot-group-id|ot-allow|ot-do-not|cookieconsent/i;
  // Issue #431: identity markers for non-application widget forms, tested
  // against action/id/class/name/aria-label/role. Word-bounded so
  // "application-form" or "research" can never match.
  const NON_APP_IDENTITY =
    /\bnewsletter\b|\bsubscrib|\bsubscription\b|\bmailing\b|\bsign[-_ ]?(up|in)\b|\blog[-_ ]?(in|out)\b|\blogin\b|\bsignin\b|\bsearch\b|\bsearching\b/i;
  // Issue #431: small-widget submit labels. Only decisive on forms with ≤2
  // fillable controls — a real application form's submit never says these.
  const WIDGET_SUBMIT = /^(subscribe|sign up|log in|sign in|search|join|go|ok)\b/i;
  const FILLABLE_TYPES = ['hidden', 'submit', 'button'];

  const fillableControls = (form: HTMLFormElement): Element[] =>
    Array.from(form.querySelectorAll('input, textarea, select')).filter((el) => {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return !FILLABLE_TYPES.includes(t) && !CONSENT.test(el.id) && !CONSENT.test(el.getAttribute('name') ?? '');
    });

  /** Issue #431: does this <form> look like a newsletter/search/login widget? */
  const isNonApplicationForm = (form: HTMLFormElement): boolean => {
    const identity = [
      form.getAttribute('action') ?? '',
      form.id ?? '',
      typeof form.className === 'string' ? form.className : '',
      form.getAttribute('name') ?? '',
      form.getAttribute('aria-label') ?? '',
      form.getAttribute('role') ?? ''
    ].join(' ');
    if (NON_APP_IDENTITY.test(identity)) return true;
    const fillable = fillableControls(form);
    const submitText = (
      (form.querySelector('[type=submit], button') as HTMLElement | null)?.textContent ?? ''
    ).trim();
    if (fillable.length <= 2 && WIDGET_SUBMIT.test(submitText)) return true;
    // Small forms get content scrutiny: a search box (q/keyword placeholders)
    // or a "receive an email every week" subscribe box is never an application.
    if (fillable.length <= 3) {
      const hints = fillable
        .map((el) =>
          `${el.getAttribute('name') ?? ''} ${el.id} ${el.getAttribute('placeholder') ?? ''} ${
            el.getAttribute('aria-label') ?? ''
          }`.toLowerCase()
        )
        .join(' ');
      if (/\bq\b|\bquery\b|\bsearch\b|\bkeyword/.test(hints)) return true;
      const text = (form.textContent ?? '').toLowerCase();
      if (/receive an email|newsletter|subscribe/.test(text)) return true;
    }
    return false;
  };

  // r20 (#451): Ashby marks questions required via the LABEL's class
  // (_required_…) — the input attribute stays false, which is how the
  // required-empty gate missed the location. A label whose class declares
  // required makes the field required.
  const labelRequired = (label: Element | null | undefined): boolean => {
    if (!label) return false;
    const cls =
      typeof label.className === 'string'
        ? label.className
        : (label.getAttribute('class') ?? '');
    return /(^|[\s_-])required([\s_-]|$)/i.test(cls);
  };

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
  ): { text: string; forId: string | null; required: boolean } | null => {
    let cur: ParentNode | null = start.parentElement;
    for (let hops = 0; cur && hops < 6; hops++) {
      const el = cur as Element;
      if (el.tagName === 'FIELDSET') {
        const legend = el.querySelector('legend');
        const lt = legend ? (legend.textContent || '').trim() : '';
        if (lt) return { text: lt, forId: null, required: false };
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
        if (t) return { text: t, forId, required: labelRequired(l) };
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

  /** Issue #514 — the Breezy question-wrapper walk. When a control has NO
   * label association at all, its question text often lives in the
   * surrounding question block, outside any <label> chain: a wrapper
   * aria-label/-labelledby, or an element rendered BEFORE the control inside
   * the wrapper (a heading or a title block — the question always precedes
   * the field). Bounded at 6 hops like the label climb. `exclude` are texts
   * that must never be taken as the question (the radio path passes its
   * option texts so an option label can never masquerade as the question);
   * a LABEL wrapper is skipped outright for the same reason. A control whose
   * wrapper chain offers no text — the honeypot — stays unlabeled. */
  const questionTextFromWrapper = (start: Element, exclude: string[]): string => {
    const QUESTION_BOUND = 140;
    let cur: ParentNode | null = start.parentElement;
    for (let hops = 0; cur && hops < 6; hops++) {
      const el = cur as Element;
      if (el.tagName === 'LABEL') {
        cur = el.parentElement;
        continue; // an option/wrapping label is never the question
      }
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
      const ownAria = (el.getAttribute('aria-label') || '').trim();
      const aria = byId || ownAria;
      if (
        aria &&
        aria.length <= QUESTION_BOUND &&
        !exclude.some((x) => x.trim().toLowerCase() === aria.toLowerCase())
      ) {
        return aria;
      }
      // The question zone: the wrapper's children BEFORE the control's own
      // subtree — the question text renders before the field it asks about.
      let best = '';
      for (const child of Array.from(el.childNodes)) {
        if ((child as Element).contains && (child as Element).contains(start)) break;
        if (child.nodeType === 3) {
          const t = (child.textContent || '').trim();
          if (t && t.length <= QUESTION_BOUND) best = t;
          continue;
        }
        const elc = child as Element;
        if (elc.querySelector && elc.querySelector('input, textarea, select')) continue;
        const t = (elc.textContent || '').trim();
        if (t && t.length <= QUESTION_BOUND) best = t;
      }
      if (best && !exclude.some((x) => x.trim().toLowerCase() === best.toLowerCase())) {
        return best;
      }
      cur = el.parentElement;
    }
    return '';
  };

  /** Collect the fields of one scope (a form, or the whole document). */
  const collectFromScope = (scope: ParentNode): CollectedField[] => {
    const controls = Array.from(scope.querySelectorAll('input, textarea, select')).filter(
      (el) => !CONSENT.test(el.id) && !CONSENT.test(el.getAttribute('name') ?? '')
    );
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
        // Issue #514: no fieldset legend / question label either — the Breezy
        // radio class. The wrapper walk takes over, with the option texts
        // excluded so an option label can never become the question.
        const question = questionLabelFrom(el, optionIds);
        const radioQuestion =
          question?.text || questionTextFromWrapper(el, options) || '';
        fields.push({
          id: groupName || 'field_' + fields.length,
          label: radioQuestion,
          nameAttr: el.getAttribute('name') || '',
          type: 'checkbox', // legacy convention: radio/checkbox both collect as 'checkbox'
          required:
            group.some(
              (r) => (r as HTMLInputElement).required || !!r.getAttribute('aria-required')
            ) ||
            (question ? question.required : false) ||
            // canary r40 (the owner-escalated radio round): the Ashby radio
            // groups are required by the Ashby's own JS validation ("Missing
            // entry for required field") with NO DOM signal — no attribute,
            // no aria-required, no required class on the question label
            // (measured live: the scrape's requiredIds missed every group,
            // the fills never drove the unmapped radios, and the captcha-skip
            // fired before any human saw the form). A radio group WITH a
            // question label is a screening question — de-facto mandatory.
            // The orphan groups (no question label) stay not-required:
            // nothing identifies them as screening questions.
            !!question,
          options: options.length > 0 ? options : undefined,
          ariaLabel: el.getAttribute('aria-label') || undefined,
          automationId: automationIdFor(el)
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
      // Issue #432 + r20 (#451): nameless/idless widgets (Ashby's location
      // combobox) take the orphan question label's `for` uuid as their stable
      // handle, its text as the question, and its required declaration as the
      // field's (Ashby marks required via the label's class — the input
      // attribute stays false).
      let orphanRequired = false;
      if (id === '') {
        const orphan = questionLabelFrom(el, null);
        if (orphan) {
          id = orphan.forId || 'field_' + fields.length;
          if (label === '') label = orphan.text;
          orphanRequired = orphan.required;
        }
      }
      // Issue #514: STILL no question text (and the control already has a
      // name/id, so the orphan-label climb never ran) — the Breezy class.
      // The wrapper walk supplies the question; a wrapper chain with no text
      // (the honeypot) stays unlabeled.
      if (label === '') {
        label = questionTextFromWrapper(el, []);
      }
      if (id === '') id = 'field_' + fields.length;
      fields.push({
        id,
        label,
        nameAttr: el.getAttribute('name') || '',
        type,
        required:
          input.required ||
          !!el.getAttribute('aria-required') ||
          orphanRequired ||
          labelRequired(labelFor) ||
          labelRequired(el.closest('label')),
        // Issue #123: OTP-detection hints — captured only when present so an
        // absent attribute never masquerades as an empty-string match.
        placeholder: el.getAttribute('placeholder') || undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined,
        inputMode: el.getAttribute('inputmode') || undefined,
        maxLength: el.getAttribute('maxlength') || undefined,
        automationId: automationIdFor(el),
        options:
          el.tagName === 'SELECT'
            ? Array.from((el as HTMLSelectElement).options).map((o) => o.textContent!.trim())
            : undefined
      });
    }
    return fields;
  };

  const submitTextOf = (scope: ParentNode): string =>
    ((scope.querySelector('[type=submit], button') as HTMLElement | null)?.textContent || '');

  /** Item 3: generic Workday widget ids — never a semantic contract. */
  const GENERIC_WORKDAY_WIDGET_IDS =
    /^(textInput|textInputBox|checkboxPanel|radioPanel|toggle|selectBox)$/i;
  const automationIdFor = (el: Element): string | null => {
    const own = el.getAttribute('data-automation-id');
    if (own && !GENERIC_WORKDAY_WIDGET_IDS.test(own)) return own;
    const wrapper = el.closest('[data-metadata-id]');
    const metaId = wrapper?.getAttribute('data-metadata-id');
    return metaId ?? own ?? null;
  };

  // Issue #431: enumerate every <form>; the first APPLICATION form wins.
  const forms = Array.from(doc.querySelectorAll('form')) as HTMLFormElement[];
  for (const form of forms) {
    if (isNonApplicationForm(form)) continue;
    const fields = collectFromScope(form);
    if (fields.length > 0) {
      return { ok: true, fields, submitText: submitTextOf(form) };
    }
  }
  if (forms.length > 0) {
    // Every <form> on the page is a widget — presenting any of them as "the
    // application form" is exactly the r16 wrong-form bug. Reject so the
    // agent keeps hopping (follows the Apply CTA) instead of filling them.
    return { ok: false, fields: [], submitText: '', error: NON_APPLICATION_FORM_ERROR };
  }
  // Formless fallback (Workday): document-wide collection, unchanged.
  const fields = collectFromScope(doc);
  // Issue #551 (smartrecruiters anatomy, qa-evidence/jl551): a FORMLESS page
  // never went through the <form> widget classifier — a marketing home's
  // location/search/subscribe controls passed readiness and the run died
  // later with "could not fill any fields" (r47's Red Bull verdict). Same
  // scrutiny here: when EVERY collected control looks like widget UI the
  // page is not an application. A single real field keeps the page (mixed
  // control sets are real forms — Ashby's formless application carries a
  // location widget among name/email/phone).
  if (fields.length > 0) {
    const WIDGET_HINT =
      /\bq\b|query|search|keyword|location|subscribe|newsletter|language|country|region|filter/i;
    const allWidget = fields.every((f) =>
      WIDGET_HINT.test(
        `${f.id} ${f.nameAttr} ${f.label} ${f.placeholder ?? ''} ${f.ariaLabel ?? ''}`.toLowerCase()
      )
    );
    if (allWidget) {
      return { ok: false, fields: [], submitText: '', error: NON_APPLICATION_FORM_ERROR };
    }
  }
  return { ok: fields.length > 0, fields, submitText: submitTextOf(doc) };
}
