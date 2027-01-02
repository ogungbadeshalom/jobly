/**
 * Field mapping heuristics (issue #17): map scraped form fields to the local
 * profile + learned answers. Pure functions over a simple field shape so they
 * are testable without Electron. Greenhouse-first (its structured forms use
 * stable `name`/`id` attributes: `job_application[location]`,
 * `question_[id]`, etc.).
 */

import { normalizeQuestion } from './learned-answers';

export interface ProfileData {
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  location?: string;
  linkedin?: string;
  website?: string;
  github?: string;
  resumePath?: string;
  /** Issue #185: optional cover-letter file path, attached to cover-letter
   * inputs when the profile provides one. */
  coverLetterPath?: string;
  title?: string;
  skills?: string[];
  summary?: string;
}

export interface FormField {
  /** Unique id within the form (the DOM element's name or generated id). */
  id: string;
  label: string;
  nameAttr: string;
  type: 'text' | 'textarea' | 'select' | 'checkbox' | 'file' | 'email' | 'tel' | 'url';
  required: boolean;
  options?: string[];
  /**
   * Item 3: the Workday semantic contract — data-automation-id, or the
   * wrapper data-metadata-id for nested textInput widgets. Null when absent.
   */
  automationId?: string | null;
}

export interface MappedField {
  field: FormField;
  /** The value to fill, or null if we have nothing. */
  value: string | null;
  /** Where the value came from (profile key, the C.Q store, the answer
   * library, or null). Issue #506: C.Q hits carry their own source so the
   * journal/review card can log `store` vs `library`. */
  source: 'profile' | 'cq' | 'learned' | null;
}

/**
 * Derive first/last name from the profile: prefer explicit firstName/lastName,
 * else split `name` on the first space ("First Last" convention).
 */
export function deriveFirstLastName(
  profile: ProfileData
): { firstName: string; lastName: string } {
  const first = profile.firstName?.trim() || (profile.name ?? '').trim().split(/\s+/)[0] || '';
  const rest = (profile.name ?? '').trim().split(/\s+/).slice(1).join(' ');
  const last = profile.lastName?.trim() || rest || '';
  return { firstName: first, lastName: last };
}

const PROFILE_MATCHERS: [keyof ProfileData, RegExp][] = [
  ['firstName', /first[\s_-]*name|^given[\s_-]*name$|^\bvoornaam\b$|^\bprénom$|^\bvorname\b/i],
  ['lastName', /last[\s_-]*name|^surname$|^family[\s_-]*name$|^\bachternaam\b$|^\bnachname\b$|^\bnom$|^\bfamilienaam\b/i],
  ['name', /(^full[\s_-]*name$)|(^name$)|(^your[\s_-]*name$)|^\bvolledige[\s_-]*naam$|^\bnom[\s_-]*complet$|^\bvor[- ]und[- ]nachname\b/i],
  ['email', /\bemail\b|e-?mail|\bemailadres\b|\bemailadresse\b|\bcourriel\b/i],
  ['phone', /\bphone\b|mobile|tel|\btelefoonnummer\b|\btelefonnummer\b|\btéléphone\b|\btelefon\b|\bnuméro de téléphone\b/i],
  ['linkedin', /linkedin/i],
  ['github', /github/i],
  ['website', /website|portfolio|blog|personal[\s_-]*(url|site)/i],
  ['location', /location|city|country|address|\bplz\b|^\bpostleitzahl\b$|^\bcode[\s_-]*postal\b$|^\bpostcode\b$|^\bwohnort\b$|^\badresse\b$/i]
];

function matchesName(field: FormField, re: RegExp): boolean {
  return re.test(field.nameAttr) || re.test(field.label) || re.test(field.id);
}

/** The name/label/id text a field is matched against. */
function matchesTarget(field: Pick<FormField, 'nameAttr' | 'label' | 'id'>): string {
  return `${field.nameAttr}\n${field.label}\n${field.id}`;
}

/**
 * Issue #558 §3 (PR-6) — NEVER-autofill guard: a password or legal-consent
 * field must never be populated from profile/learned/C.Q. Detected by the
 * input type + label/name tokens (EN + DE/FR: Passwort, mot de passe).
 */
export function isNeverAutofill(field: Pick<FormField, 'label' | 'nameAttr' | 'id' | 'type'>): boolean {
  const target = `${field.nameAttr}\n${field.label}\n${field.id}`;
  if (/\bpassword\b|\bpasswort\b|mot de passe|\bmdp\b/i.test(target)) return true;
  if (field.type === 'checkbox' && /consent|privacy|terms (of|and)? ?service|datenschutz|einwilligung|conditions g.n.rales/i.test(target)) {
    return true;
  }
  return false;
}

/** Map a single field to a profile value, or fall through to learned answers. */
export function mapField(
  field: FormField,
  profile: ProfileData,
  learnedLookup: (question: string) => string | null,
  cqLookup?: (question: string) => string | null
): MappedField {
  if (isNeverAutofill(field)) {
    return { field, value: null, source: null };
  }
  if (field.type === 'file') {
    return { field, value: profile.resumePath ?? null, source: profile.resumePath ? 'profile' : null };
  }
  // first_name/last_name get their own matcher: derived by splitting `name`
  // when the profile lacks explicit firstName/lastName.
  if (/first[\s_-]*name|^given[\s_-]*name$|^\bvoornaam\b$|^\bprénom$|^\bvorname\b/i.test(matchesTarget(field))) {
    const { firstName } = deriveFirstLastName(profile);
    if (firstName) return { field, value: firstName, source: 'profile' };
  }
  if (/last[\s_-]*name|^surname$|^family[\s_-]*name$|^\bachternaam\b$|^\bnachname\b$|^\bnom$|^\bfamilienaam\b/i.test(matchesTarget(field))) {
    const { lastName } = deriveFirstLastName(profile);
    if (lastName) return { field, value: lastName, source: 'profile' };
  }
  for (const [key, re] of PROFILE_MATCHERS) {
    if (matchesName(field, re) && profile[key]) {
      return { field, value: String(profile[key]), source: 'profile' };
    }
  }
  // C.Q tier (Commonly Asked Questions): user-entered Q&A for fields the AI
  // cannot infer. Precedence: profile > C.Q > learned. Try the label first,
  // then the greenhouse-derived text (same resolution as learned below).
  if (cqLookup) {
    const cq = cqLookup(field.label) ?? cqLookup(greenhouseLabel(field));
    if (cq !== null && cq !== undefined) {
      return { field, value: cq, source: 'cq' };
    }
  }
  // Issue #33 features-9: the scrape script often yields '' for labels
  // (Greenhouse custom questions without <label for>), and answers are saved
  // under greenhouseLabel-derived text. Try the label first, then the
  // nameAttr-derived text.
  const learned = learnedLookup(field.label) ?? learnedLookup(greenhouseLabel(field));
  if (learned !== null) {
    return { field, value: learned, source: 'learned' };
  }
  return { field, value: null, source: null };
}

/** Map all fields. Returns fills plus the unmapped questions needing the user. */
export function mapForm(
  fields: FormField[],
  profile: ProfileData,
  learnedLookup: (question: string) => string | null,
  cqLookup?: (question: string) => string | null
): { mapped: MappedField[]; unmapped: FormField[] } {
  const mapped: MappedField[] = [];
  const unmapped: FormField[] = [];
  for (const f of fields) {
    if (f.type === 'file' && profile.resumePath) {
      mapped.push({ field: f, value: profile.resumePath, source: 'profile' });
      continue;
    }
    const m = mapField(f, profile, learnedLookup, cqLookup);
    if (m.value !== null) mapped.push(m);
    else unmapped.push(f);
  }
  return { mapped, unmapped };
}

/**
 * Greenhouse-specific: its structured application forms name fields
 * `job_application[...]` for profile/contact data and render custom questions
 * inside `question_` labeled blocks. This recognizes a Greenhouse field and
 * extracts a clean human label from its name attribute.
 */
export function greenhouseLabel(field: Pick<FormField, 'nameAttr' | 'label' | 'id'>): string {
  const m = field.nameAttr.match(/^job_application\[([^\]]+)\]$/);
  if (m) {
    return m[1]
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  if (field.label) return field.label;
  return field.id.replace(/[_-]/g, ' ').trim();
}

/**
 * Issue #187: the required fields the agent could NOT answer, as human
 * labels. `answeredIds` carries the ids that were mapped/filled (all tiers),
 * so a required field filled by any tier is not counted as a miss.
 */
export function unansweredRequiredFields(
  fields: Pick<FormField, 'id' | 'label' | 'nameAttr'>[],
  answeredIds?: Set<string>
): string[] {
  const labels: string[] = [];
  for (const f of fields) {
    if (!('required' in f && (f as FormField).required)) continue;
    if (answeredIds?.has(f.id)) continue;
    labels.push(greenhouseLabel(f as FormField) || f.id);
  }
  return labels;
}

/** Issue #187: one user-facing line for the review/run-modal surface. */
export function formatUnansweredRequired(labels: string[]): string {
  if (labels.length === 0) return '';
  const n = labels.length;
  const list = labels.map((l) => `${l}*`).join(', ');
  return n === 1
    ? `1 required field unanswered: ${list}`
    : `${n} required fields unanswered: ${list}`;
}

export { normalizeQuestion };
