/**
 * Playbook-coverage audit slice 2 — GREENHOUSE SCHEMA-FIRST
 * (docs/RESEARCH-ats-form-playbooks.md §1/§12, architectural move 1:
 * "metadata-first apply").
 *
 * Greenhouse publishes the complete application form BEFORE the agent ever
 * opens a page: `https://boards-api.greenhouse.io/v1/boards/{token}/jobs/
 * {id}?questions=true` returns questions[] (label, required, fields[] with
 * name/type), location_questions[], compliance[] and demographic_questions[].
 * The fill plan is compiled from this metadata; the page scrape becomes the
 * EXECUTOR + VERIFIER, not the discoverer. Greenhouse does not enforce
 * required fields server-side (validation is client-side) — the #451
 * pre-click required-empty gate stays mandatory regardless.
 *
 * Pure module: URL/JSON in, plan out. The FETCH seam is injected (production
 * rides the app-wide dispatcher — the undici pin constraint; no second HTTP
 * stack here).
 */

import { mapField, type FormField, type ProfileData } from './field-mapping';

export interface GreenhouseSchemaRequest {
  url: string;
  boardToken: string;
  jobId: string;
}

interface RawSchemaField {
  name?: unknown;
  type?: unknown;
}

interface RawSchemaQuestion {
  label?: unknown;
  required?: unknown;
  fields?: unknown;
}

/** Raw = the documented board-API response shape (loose — the parser
 * validates, never trusts). */
export type RawGreenhouseSchema = {
  questions?: unknown;
  location_questions?: unknown;
  compliance?: unknown;
  demographic_questions?: unknown;
} | null | undefined;

/**
 * The schema request for a HOSTED greenhouse board URL
 * (`boards.greenhouse.io/<token>/jobs/<id>` or the job-boards variant).
 * Embedded careers pages carry only `gh_jid` — no board token in the URL —
 * so no schema request is constructible there (null): the page scrape stays
 * the path for those. Non-greenhouse URLs: null.
 */
export function greenhouseSchemaRequest(url: string): GreenhouseSchemaRequest | null {
  const m = url.match(
    /^https:\/\/(?:job-)?boards\.greenhouse\.io\/([A-Za-z0-9_-]+)\/jobs\/([A-Za-z0-9_-]+)/i
  );
  if (!m) return null;
  const [, boardToken, jobId] = m;
  return {
    url: `https://boards-api.greenhouse.io/v1/boards/${boardToken}/jobs/${jobId}?questions=true`,
    boardToken,
    jobId
  };
}

const TYPE_MAP: Record<string, FormField['type']> = {
  input_text: 'text',
  input_file: 'file',
  input_hidden: 'hidden',
  textarea: 'textarea',
  multi_value_single_select: 'select',
  multi_value_multi_select: 'select',
  input_email: 'email',
  input_phone: 'tel',
  input_url: 'url'
};

function parseQuestionSection(
  raw: unknown,
  out: FormField[]
): void {
  if (!Array.isArray(raw)) return;
  for (const q of raw as RawSchemaQuestion[]) {
    if (!q || typeof q !== 'object') continue;
    const label = typeof q.label === 'string' ? q.label.trim() : '';
    const required = q.required === true;
    if (!Array.isArray(q.fields)) continue;
    for (const f of q.fields as RawSchemaField[]) {
      if (!f || typeof f !== 'object') continue;
      const name = typeof f.name === 'string' ? f.name : '';
      if (!name) continue;
      const rawType = String(f.type ?? 'input_text');
      // Hidden fields are not fillables — never part of the plan.
      if (rawType === 'input_hidden') continue;
      const type = TYPE_MAP[rawType] ?? 'text';
      out.push({
        id: name,
        label,
        nameAttr: name,
        type,
        required
      });
    }
  }
}

export interface GreenhouseSchemaFields {
  fields: FormField[];
}

/** Parse the documented response into fillable FormField entries (the same
 * shape the page scraper produces, so the plan and the scrape are directly
 * comparable). Tolerant: null/empty/missing sections → an empty plan. */
export function parseGreenhouseSchema(raw: RawGreenhouseSchema): GreenhouseSchemaFields {
  const fields: FormField[] = [];
  if (!raw || typeof raw !== 'object') return { fields };
  parseQuestionSection(raw.questions, fields);
  parseQuestionSection(raw.location_questions, fields);
  parseQuestionSection(raw.compliance, fields);
  parseQuestionSection(raw.demographic_questions, fields);
  return { fields };
}

export interface GreenhouseSchemaPlan {
  /** field name → the resolved value (profile / C.Q / library precedence —
   * the SAME mapField the page tiers use). */
  mapped: Map<string, string>;
  /** Field names nothing could answer up front — the page tiers proceed. */
  unmappedIds: string[];
}

/** Compile the fill plan: every schema field goes through the SAME
 * field-mapping precedence as the page tiers (profile > C.Q > learned), so
 * a schema-pre-mapped value can never disagree with what the page tiers
 * would have resolved — the metadata only moves the resolution EARLIER. */
export function planFromSchema(
  parsed: GreenhouseSchemaFields,
  profile: ProfileData,
  lookup: (question: string) => string | null
): GreenhouseSchemaPlan {
  const mapped = new Map<string, string>();
  const unmappedIds: string[] = [];
  for (const f of parsed.fields) {
    if (f.type === 'file') continue; // the attach flow owns file inputs
    const m = mapField(f, profile, lookup);
    if (m.value !== null && String(m.value).trim() !== '') {
      mapped.set(f.id, String(m.value).trim());
    } else {
      unmappedIds.push(f.id);
    }
  }
  return { mapped, unmappedIds };
}