// Issue #158 Phase 1 — deterministic-first ATS field resolver.
//
// Weighted keyword scoring with guard-words and negatives + a 0.7 confidence
// gate (below the gate → "needs review", NEVER guess). Honeypot detection.
// Workday data-automation-id selector map (Phase 2).
//
// Ported patterns (per issue #158's playbook):
// - Weighted scoring + negatives + DEFAULT_MIN_CONFIDENCE=0.7:
//   job-filler/packages/ats/src/resolver.ts (MIT).
// - Guard-word rules ("never fill phone into 'Phone Extension'"):
//   ChamPro/ats-autofill dom-toolkit.js (MIT).
// - Workday data-automation-id selector map:
//   Jobify workday.ts selector-map pattern (MIT).
//
// Rules honored: 100% deterministic (no vision/LLM in this layer); below-gate
// fields are surfaced for review rather than guessed; honeypots never touched.

export const CONFIDENCE_GATE = 0.7;

/** Field shape the resolver consumes (subset of the extractor's output). */
export interface ResolverField {
  id: string;
  label: string;
  nameAttr: string;
  /** Item 3: the captured data-automation-id (or Workday data-metadata-id)
   * when the scrape found one — the site-authored semantic contract. */
  automationId: string | null;
  ariaLabel: string | null;
  placeholder: string | null;
  type: string;
  options: string[];
}

export interface ResolveResult {
  /** Semantic key, or null when below the gate (needs review). */
  key: string | null;
  confidence: number;
  /** Which signal won: 'workday-map' | 'rule' | 'option-match' | null. */
  source: 'workday-map' | 'rule' | 'option-match' | null;
}

/** Semantic keys this layer can emit. */
export type SemanticKey = string;

interface Rule {
  key: SemanticKey;
  /** Positive signals, weighted by where they matched. */
  patterns: RegExp[];
  /** Guard-words: if present, this key must NOT be assigned. */
  guards?: RegExp[];
  /** Option-text signals for select/checkbox widgets. */
  optionPatterns?: RegExp[];
}

/**
 * The rules table. Order matters only within equal weights — scoring is
 * per-rule, so overlap between rules is resolved by confidence, not order.
 * Keys follow the playbook's namespace: person.*, address.*, visa.*,
 * education.*, experience.*, links.*.
 */
const RULES: Rule[] = [
  // links.* — most specific first (guards keep email from eating these)
  { key: 'links.linkedin', patterns: [/linkedin/i], guards: [/referr/i] },
  { key: 'links.github', patterns: [/github/i], guards: [/referr/i] },
  { key: 'links.portfolio', patterns: [/portfolio|personal[\s_-]*(site|url)|\bwebsite\b/i], guards: [/company|employer/i] },
  // Issue #185: cover-letter fields — must win before anything generic.
  {
    key: 'cover_letter',
    patterns: [/cover[\s_-]*letter/i, /covering[\s_-]*letter/i, /motivation[\s_-]*letter/i],
    guards: [/resume|\bcv\b/i]
  },
  // person.*
  {
    key: 'person.first_name',
    patterns: [/first[\s_-]*name/i, /^given[\s_-]*name$/i, /^fname$/i],
    guards: [/referr|emergency|contact[\s_-]*of/i]
  },
  {
    key: 'person.last_name',
    patterns: [/last[\s_-]*name/i, /^surname$/i, /^family[\s_-]*name$/i, /^lname$/i],
    guards: [/referr|emergency/i]
  },
  {
    key: 'person.full_name',
    patterns: [/full[\s_-]*name/i, /^your[\s_-]*name$/i, /^name$/i],
    guards: [/company|employer|referr|emergency|user[\s_-]*name|host/i]
  },
  {
    key: 'person.email',
    patterns: [/\be-?mail\b/i],
    guards: [/referr|extension|verify|confirm|friend|alternative|secondary|emergency/i]
  },
  {
    key: 'person.phone',
    patterns: [/\bphone\b/i, /\bmobile\b/i, /\bcell\b/i, /\btelephone\b/i],
    guards: [/extension/i]
  },
  // address.*
  { key: 'address.line1', patterns: [/address[\s_-]*line[\s_-]*1/i, /^street[\s_-]*address$/i, /^address$/i] },
  { key: 'address.line2', patterns: [/address[\s_-]*line[\s_-]*2/i, /apt|suite|unit/i] },
  { key: 'address.city', patterns: [/\bcity\b/i], guards: [/company|school/i] },
  { key: 'address.state', patterns: [/state[\s_-]*province/i, /^state$/i], guards: [/licensed|license/i] },
  { key: 'address.postal_code', patterns: [/postal[\s_-]*code/i, /\bzip\b/i, /zip[\s_-]*code/i] },
  { key: 'address.country', patterns: [/\bcountry\b/i] },
  // visa.*
  {
    key: 'visa.work_auth',
    patterns: [/legally[\s_-]*authorized[\s_-]*to[\s_-]*work/i, /authorized[\s_-]*to[\s_-]*work/i, /work[\s_-]*authorization/i],
    optionPatterns: [/^yes$/i, /^no$/i]
  },
  {
    key: 'visa.need_sponsorship',
    patterns: [
      /require[\s_-]*sponsorship/i,
      /need[\s_-]*sponsorship/i,
      /sponsorship[\s_-]*(required|needed)/i,
      /sponsor[\s_-]*visa/i,
      /visa[\s_-]*sponsorship/i
    ],
    optionPatterns: [/^yes$/i, /^no$/i]
  },
  // education.*
  { key: 'education.degree', patterns: [/\bdegree\b/i, /highest[\s_-]*(education|degree)/i, /education[\s_-]*level/i] },
  { key: 'education.school', patterns: [/(school|university|college|institution)/i, /field[\s_-]*of[\s_-]*study/i] },
  // experience.*
  { key: 'experience.years', patterns: [/years?[\s_-]*of[\s_-]*experience/i, /total[\s_-]*experience/i] },
  { key: 'experience.title', patterns: [/(current|most[\s_-]*recent|previous)[\s_-]*(job\s*)?title/i, /^job[\s_-]*title$/i, /^title$/i], guards: [/desired|preferred/i] },
  { key: 'experience.company', patterns: [/(current|most[\s_-]*recent|previous)[\s_-]*(company|employer)/i, /^company$/i, /^employer$/i], guards: [/desired/i] },
  { key: 'experience.start_date', patterns: [/start[\s_-]*date/i], guards: [/available|earliest/i] },
  { key: 'experience.end_date', patterns: [/end[\s_-]*date/i] },
  { key: 'experience.description', patterns: [/description/i, /responsibilit/i] }
];

/**
 * Weighted scoring: label hits are worth the most, then aria-label, then
 * nameAttr, then placeholder, then id. Guard-words veto the rule entirely.
 */
const WEIGHTS = { label: 0.5, ariaLabel: 0.4, nameAttr: 0.35, placeholder: 0.25, id: 0.2 } as const;

/** Texts the resolver matches against, with their weight. */
function weightedTexts(f: ResolverField): Array<{ text: string; weight: number }> {
  return [
    { text: f.label ?? '', weight: WEIGHTS.label },
    { text: f.ariaLabel ?? '', weight: WEIGHTS.ariaLabel },
    { text: f.nameAttr ?? '', weight: WEIGHTS.nameAttr },
    { text: f.placeholder ?? '', weight: WEIGHTS.placeholder },
    { text: f.id ?? '', weight: WEIGHTS.id }
  ].filter((t) => t.text.length > 0);
}

/** Honeypot signals — a field asking to stay empty is never touched. */
const HONEYPOT_PATTERNS = [
  /leave[\s_-]*(this[\s_-]*field[\s_-]*)?blank/i,
  /do\s*not[\s_-]*fill/i,
  /^hp[_-]/i,
  /honeypot/i
];

export function isHoneypot(f: ResolverField): boolean {
  const texts = [f.label ?? '', f.nameAttr ?? '', f.ariaLabel ?? '', f.placeholder ?? ''];
  return HONEYPOT_PATTERNS.some((re) => texts.some((t) => re.test(t)));
}

/**
 * Issue #185 — cover-letter field detection. A field is a cover-letter
 * request when its identifying text mentions "cover letter/letter" while
 * NOT being a resume request ("CV"/"resume" win — they are distinct uploads).
 * Works for both file inputs and free-text cover-letter boxes.
 */
export function isCoverLetterField(f: ResolverField): boolean {
  const texts = [f.label ?? '', f.nameAttr ?? '', f.ariaLabel ?? '', f.placeholder ?? ''];
  const resumeRe = /\bresume\b|\bcv\b|curriculum[\s_-]*vitae/i;
  const coverRe = /cover[\s_-]*ing?[\s_-]*letter|cover[\s_-]*letter/i;
  return texts.some((t) => coverRe.test(t)) && !texts.some((t) => resumeRe.test(t));
}

/**
 * Workday data-automation-id → semantic key (Phase 2). Ported from the
 * Jobify workday.ts selector-map pattern (MIT). Includes wizard-page
 * selectors — Workday applications flow page by page and Jobly previously
 * had no Workday coverage at all.
 */
export const WORKDAY_AUTOMATION_MAP = new Map<string, SemanticKey>([
  // person/contact
  ['email', 'person.email'],
  ['phone-number', 'person.phone'],
  ['phoneNumber', 'person.phone'],
  ['first name', 'person.first_name'],
  ['last name', 'person.last_name'],
  ['middle name', 'person.middle_name'],
  ['full name', 'person.full_name'],
  // address
  ['addressSection_addressLine1', 'address.line1'],
  ['addressSection_addressLine2', 'address.line2'],
  ['addressSection_city', 'address.city'],
  ['addressSection_country', 'address.country'],
  ['addressSection_stateProvince', 'address.state'],
  ['addressSection_postalCode', 'address.postal_code'],
  // links
  ['linkedin', 'links.linkedin'],
  ['github', 'links.github'],
  ['website', 'links.portfolio'],
  // wizard pages (the page-by-page flow)
  ['previousPage', 'wizard.previous_page'],
  ['nextPage', 'wizard.next_page'],
  ['applyFlowStep', 'wizard.step'],
  ['worker-role-wordmark', 'wizard.brand'],
  // widgets
  ['workdaySkills', 'experience.skills'],
  ['educationSection_degree', 'education.degree'],
  ['educationSection_school', 'education.school'],
  // Item 3 (reference: g-kolipak/workday-job-application-automation, MIT):
  // Workday nests real inputs inside generic widget wrappers —
  //   [data-automation-id='textInput'][data-metadata-id='textInput.jobHistoryCompany']
  //     > input[data-automation-id='textInputBox']
  // The scrape resolves the wrapper's data-metadata-id onto the field, and
  // the GENERIC wrapper ids below must never resolve as semantic contracts.
  ['textInput.jobHistoryCompany', 'experience.company']
]);

/**
 * Item 3 — the Workday flow contract (selector intelligence, NOT a
 * dependency). Reference: g-kolipak/workday-job-application-automation
 * (MIT) — its live flow pins the two-hop entry and the wizard page order;
 * each wizard page ends in a Next-equivalent control followed by a
 * load-state wait before the next scrape (its `wait_for_load_state("load")`
 * after every "Next").
 */
export const WORKDAY_FLOW = {
  /** Two-hop entry — matches the APPLY-HOP contract (MAX_APPLY_HOPS = 2):
   * hop 1 clicks the tenant's Apply control, hop 2 opens the wizard
   * ("Apply manually" when Workday offers the account-vs-manual fork). */
  entry: ['apply-cta', 'apply-manually'],
  /** Wizard pages in the reference flow order. */
  pages: [
    'resume-upload',
    'job-history',
    'eligibility',
    'demographics',
    'personal-info',
    'review-submit'
  ],
  /** What ends every wizard page (the navigation contract per page). */
  pageEndsWith: 'next-equivalent + load-state wait',
  /** Widget recipes mined from the reference (how each control is driven). */
  widgetRecipes: {
    dropdown: 'open by label, pick via role=option; Workday nests the clickable div inside the option — click the nested div, never the option text alone',
    textInput: 'the visible input is the INNER data-automation-id="textInputBox"; field identity comes from the wrapper data-metadata-id (e.g. textInput.jobHistoryCompany)',
    fileUpload: 'plain input[type="file"] — setInputFiles; the resume page is the FIRST wizard page'
  },
  /**
   * Expected breakage classes the canary probes watch for (item 3
   * instrumentation in the apply agent's hop/fill paths):
   *  - iframe-switch: the frame set changes across a hop (the wizard moved
   *    into/out of a frame) — locators cached against the old context die.
   *  - rerender: Workday's virtualized DOM re-renders between hops — a
   *    filled field's readback fails or the field vanishes; re-scrape.
   *  - consent-wall: the cookie/consent banner REAPPEARS mid-flow (hop > 0)
   *    and must be dismissed again before the next probe.
   */
  breakageClasses: ['iframe-switch', 'rerender', 'consent-wall']
} as const;

/** Score one field against the rules table. Deterministic. */
export function resolveField(f: ResolverField): ResolveResult {
  // Honeypots never resolve — the fill layer must skip them entirely.
  if (isHoneypot(f)) return { key: null, confidence: 0, source: null };

  // 1. Workday data-automation-id: an explicit, site-authored semantic
  //    contract — highest confidence available. Item 3: the lookup runs
  //    against the CAPTURED data-automation-id / data-metadata-id (the old
  //    seam tested the name attribute only, so the map could never fire on
  //    real Workday DOM); the name attribute stays as the legacy fallback.
  const automationId = f.automationId ?? f.nameAttr;
  const mapped = WORKDAY_AUTOMATION_MAP.get(automationId);
  if (mapped) {
    return { key: mapped, confidence: 0.95, source: 'workday-map' };
  }

  const texts = weightedTexts(f);

  // 2. Rule scoring: best rule wins; guard-words veto.
  let best: { rule: Rule; confidence: number } | null = null;
  for (const rule of RULES) {
    if (rule.guards && texts.some((t) => rule.guards!.some((g) => g.test(t.text)))) {
      continue; // guard-word present — this key must NOT be assigned
    }
    let confidence = 0;
    for (const { text, weight } of texts) {
      if (rule.patterns.some((p) => p.test(text))) {
        confidence = Math.max(confidence, weight);
      }
    }
    // Canonical-label bonus: the LABEL matched cleanly (the strongest single
    // signal — the site wrote this label for exactly this kind of data).
    // Mirrors job-filler's label-preference bonus; pushes a clean label hit
    // over the 0.7 gate while weaker signals alone stay below it.
    if (
      confidence > 0 &&
      rule.patterns.some((p) => p.test(f.label ?? '')) &&
      (f.label ?? '').length <= 40 // short canonical labels, not long questions
    ) {
      confidence = Math.min(1, confidence + 0.3);
    }
    // Option-text match for select/checkbox widgets (screening questions).
    if (
      rule.optionPatterns &&
      (f.type === 'select' || f.type === 'checkbox') &&
      f.options.length > 0 &&
      texts.some((t) => rule.patterns.some((p) => p.test(t.text)))
    ) {
      // question text + yes/no options → strong signal
      confidence = Math.max(confidence, 0.8);
    }
    if (confidence > 0 && (!best || confidence > best.confidence)) {
      best = { rule, confidence };
    }
  }

  if (best && best.confidence >= CONFIDENCE_GATE) {
    return { key: best.rule.key, confidence: best.confidence, source: 'rule' };
  }
  // Below the gate → needs review. Never guess.
  return { key: null, confidence: best ? best.confidence : 0, source: null };
}
