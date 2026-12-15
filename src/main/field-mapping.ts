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
  /** Issue #185: cover-letter source — a file path or pasted text. */
  coverLetter?: string;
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
}

export interface MappedField {
  field: FormField;
  /** The value to fill, or null if we have nothing. */
  value: string | null;
  /** Where the value came from (profile key, 'learned', or null). */
  source: 'profile' | 'learned' | null;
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
  ['firstName', /first[\s_-]*name|^given[\s_-]*name$/i],
  ['lastName', /last[\s_-]*name|^surname$|^family[\s_-]*name$/i],
  ['name', /(^full[\s_-]*name$)|(^name$)|(^your[\s_-]*name$)/i],
  ['email', /\bemail\b|e-?mail/i],
  ['phone', /\bphone\b|mobile|tel/i],
  ['linkedin', /linkedin/i],
  ['github', /github/i],
  ['website', /website|portfolio|blog|personal[\s_-]*(url|site)/i],
  ['location', /location|city|country|address/i]
];

/**
 * Issue #185: a field whose text names the cover letter. Matched BEFORE the
 * generic matchers so "cover letter" is never eaten by resume/website rules.
 */
export const COVER_LETTER_RE =
  /cover[\s_-]*letter|covering[\s_-]*letter|motivation[\s_-]*letter/i;

/**
 * Issue #185: explicit marker value mapped onto a cover-letter field when the
 * profile has no content. The fill layer narrates it ("cover letter skipped —
 * no content") instead of silently dropping the field.
 */
export const COVER_LETTER_SKIPPED = '__COVER_LETTER_SKIPPED__';

function matchesName(field: FormField, re: RegExp): boolean {
  return re.test(field.nameAttr) || re.test(field.label) || re.test(field.id);
}

/** The name/label/id text a field is matched against. */
function matchesTarget(field: Pick<FormField, 'nameAttr' | 'label' | 'id'>): string {
  return `${field.nameAttr}\n${field.label}\n${field.id}`;
}

/** Map a single field to a profile value, or fall through to learned answers. */
export function mapField(
  field: FormField,
  profile: ProfileData,
  learnedLookup: (question: string) => string | null,
  cqLookup?: (question: string) => string | null
): MappedField {
  if (field.type === 'file') {
    // Issue #185: cover-letter file fields take profile.coverLetter — or an
    // explicit skip marker so the skip is narrated, never silent.
    if (COVER_LETTER_RE.test(matchesTarget(field))) {
      return {
        field,
        value: profile.coverLetter?.trim() || COVER_LETTER_SKIPPED,
        source: 'profile'
      };
    }
    return { field, value: profile.resumePath ?? null, source: profile.resumePath ? 'profile' : null };
  }
  // first_name/last_name get their own matcher: derived by splitting `name`
  // when the profile lacks explicit firstName/lastName.
  if (/first[\s_-]*name|^given[\s_-]*name$/i.test(matchesTarget(field))) {
    const { firstName } = deriveFirstLastName(profile);
    if (firstName) return { field, value: firstName, source: 'profile' };
  }
  if (/last[\s_-]*name|^surname$|^family[\s_-]*name$/i.test(matchesTarget(field))) {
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
      return { field, value: cq, source: 'learned' };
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
    // Issue #185: cover-letter fields always map (value or skip marker) so
    // they are surfaced in review instead of silently skipped.
    if (f.type === 'file' && COVER_LETTER_RE.test(matchesTarget(f))) {
      mapped.push(mapField(f, profile, learnedLookup, cqLookup));
      continue;
    }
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

export { normalizeQuestion };
