/**
 * TIER 0 — ATS RECIPES — apply-agent v2 (final architecture)
 *
 * Spec: "ATS fingerprint from URL/DOM → declarative recipe. Greenhouse first,
 * others stubbed with a registry structure so Ashby/Lever/Workable/
 * SmartRecruiters slot in later."
 *
 * A recipe is a declarative list of rules: a matcher over the field's
 * name/label/id attributes → the profile key to claim. Recipes run BEFORE
 * Tier 1, cost nothing, and never emit free text — only profile keys.
 */

export type AtsName =
  | 'icims'
  | 'greenhouse'
  | 'ashby'
  | 'lever'
  | 'workable'
  | 'smartrecruiters'
  | 'bamboohr'
  | 'recruitee'
  | 'workday';

/** Minimal field shape recipes consume (subset of FormField). */
export interface RecipeField {
  id: string;
  label: string;
  nameAttr: string;
  type: string;
}

interface RecipeRule {
  /** Matches against nameAttr, then id, then label. */
  test: RegExp;
  key: string;
}

export interface AtsRecipe {
  /** Human notes on the ATS's field-naming convention. */
  notes: string;
  rules: RecipeRule[];
}

/** URL patterns per ATS. Checked in order. */
const URL_PATTERNS: Array<{ ats: AtsName; test: RegExp }> = [
  // Issue #104: iCIMS postings live on subdomains like
  // careers-<company>.icims.com — the top launch blocker ATS.
  { ats: 'icims', test: /icims\.com/i },
  { ats: 'greenhouse', test: /boards\.greenhouse\.io|job-boards\.greenhouse\.io|greenhouse\.io/i },
  { ats: 'ashby', test: /jobs\.ashbyhq\.com|ashbyhq\.com/i },
  { ats: 'lever', test: /jobs\.lever\.co|lever\.co/i },
  { ats: 'workable', test: /apply\.workable\.com|workable\.com/i },
  { ats: 'smartrecruiters', test: /jobs\.smartrecruiters\.com|smartrecruiters\.com/i },
  // Item 1 (ATS evidence baseline): the canary-matrix ATS set must be
  // recognizable — bamboohr hosts careers on <company>.bamboohr.com
  // (secure.bamboohr.com for the ATS app), recruitee on <company>.recruitee.com.
  { ats: 'bamboohr', test: /bamboohr\.com/i },
  { ats: 'recruitee', test: /recruitee\.com|recruitee\.io/i },
  // PR-G: Workday hosts (myworkdayjobs.com / wdN.myworkdayjobs.com) get the
  // page-level dwell + combobox recipe.
  { ats: 'workday', test: /myworkdayjobs\.com|myworkdaysite\.com|workday\.com/i },
];

/** Fingerprint the ATS from the application URL. 'unknown' when no match. */
export function fingerprintAts(url: string): AtsName | 'unknown' {
  for (const { ats, test } of URL_PATTERNS) {
    if (test.test(url)) return ats;
  }
  return 'unknown';
}

/**
 * Greenhouse: structured forms name fields `job_application[first_name]`,
 * `job_application[email]`, …; custom questions live under `question_<id>`
 * and are left to Tier 1/2.
 */
const GREENHOUSE_RULES: RecipeRule[] = [
  { key: 'first_name', test: /^job_application\[first_name\]$/ },
  { key: 'last_name', test: /^job_application\[last_name\]$/ },
  { key: 'full_name', test: /^job_application\[full_name\]$/ },
  { key: 'email', test: /^job_application\[email\]$/ },
  { key: 'phone', test: /^job_application\[phone(_number)?\]$/ },
  { key: 'location', test: /^job_application\[location(_city)?\]$/ },
  { key: 'linkedin', test: /^job_application\[linkedin\]|linked_?in/i },
  { key: 'github', test: /^job_application\[github\]|github/i },
  { key: 'website', test: /^job_application\[website(_url)?\]|portfolio/i },
];

/**
 * Registry: recipes slot in here per ATS. null = no recipe yet (falls through
 * to Tier 1 immediately).
 */
export const RECIPES: Record<AtsName, AtsRecipe | null> = {
  greenhouse: {
    notes: 'job_application[...] structured names; question_<id> for custom questions',
    rules: GREENHOUSE_RULES,
  },
  // Issue #104: iCIMS field names follow "<something>_<field>" patterns
  // (e.g. "form_1_first_name") — recipe stubbed; Tier 1/2 handle mapping
  // until real iCIMS field naming is captured from live postings.
  icims: null,
  ashby: null,
  lever: null,
  workable: null,
  smartrecruiters: null,
  bamboohr: null,
  recruitee: null,
  // PR-G: Workday's field naming is covered by ats-resolver's
  // data-automation-id map; the recipe stays a stub (the input-realism
  // behaviors for Workday — dwell, combobox — live in input-realism.ts).
  workday: null,
};

/**
 * Apply a recipe: field ID → profile key for the fields the recipe claims.
 * Unclaimed fields are simply absent — the tier chain continues with them.
 */
export function applyRecipe(
  fields: RecipeField[],
  ats: AtsName | 'unknown',
): Record<string, string> {
  const recipe = ats === 'unknown' ? null : RECIPES[ats];
  if (!recipe) return {};
  const out: Record<string, string> = {};
  for (const field of fields) {
    const texts = [field.nameAttr, field.id, field.label].filter((t) => t && t.length > 0);
    for (const rule of recipe.rules) {
      if (texts.some((t) => rule.test.test(t))) {
        out[field.id] = rule.key;
        break;
      }
    }
  }
  return out;
}
