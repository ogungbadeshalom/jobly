import { describe, it, expect } from 'vitest';
import {
  greenhouseSchemaRequest,
  parseGreenhouseSchema,
  planFromSchema
} from '../src/main/greenhouse-schema';

/**
 * Playbook-coverage audit slice 2 — Greenhouse schema-first (the playbook's
 * #1 architectural move, §1/§12): `boards-api.greenhouse.io/v1/boards/
 * {token}/jobs/{id}?questions=true` returns the complete form up front —
 * build the fill plan from metadata, use the page only to execute + verify.
 * Never scrape blind when the schema is knowable.
 */

describe('greenhouseSchemaRequest — the schema URL from a hosted board URL', () => {
  it('extracts the board token + job id from the hosted board forms', () => {
    expect(greenhouseSchemaRequest('https://boards.greenhouse.io/waymo/jobs/7912801')).toEqual({
      url: 'https://boards-api.greenhouse.io/v1/boards/waymo/jobs/7912801?questions=true',
      boardToken: 'waymo',
      jobId: '7912801'
    });
    expect(
      greenhouseSchemaRequest('https://job-boards.greenhouse.io/acme/jobs/123?gh_jid=123')
    ).toEqual({
      url: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true',
      boardToken: 'acme',
      jobId: '123'
    });
  });

  it('returns null for embedded careers pages (no board token in the URL) and non-greenhouse URLs', () => {
    // gh_jid alone carries the post id, not the board token — the schema
    // request is not constructible; the page scrape stays the path.
    expect(greenhouseSchemaRequest('https://waymo.com/careers/apply?gh_jid=7912801')).toBeNull();
    expect(greenhouseSchemaRequest('https://jobs.lever.co/acme/123')).toBeNull();
  });
});

describe('parseGreenhouseSchema — the documented response shape', () => {
  it('flattens questions[] (label/required per field) and maps the documented types', () => {
    const doc = {
      questions: [
        {
          label: 'Why do you want to work here?',
          required: true,
          fields: [{ name: 'question_123', type: 'textarea' }]
        },
        {
          label: 'Departments',
          required: false,
          fields: [{ name: 'question_dept', type: 'multi_value_single_select' }]
        },
        {
          label: 'Resume',
          required: true,
          fields: [
            { name: 'resume_file', type: 'input_file' },
            { name: 'resume_text', type: 'textarea' }
          ]
        }
      ],
      location_questions: [{ label: 'Location', required: false, fields: [{ name: 'location', type: 'input_text' }] }],
      demographic_questions: [
        { label: 'Gender', required: false, fields: [{ name: 'demographic_gender', type: 'multi_value_single_select' }] }
      ]
    };
    const parsed = parseGreenhouseSchema(doc);
    const byName = new Map(parsed.fields.map((f) => [f.id, f]));
    expect(byName.get('question_123')).toMatchObject({
      label: 'Why do you want to work here?',
      required: true,
      type: 'textarea'
    });
    expect(byName.get('question_dept')?.type).toBe('select');
    expect(byName.get('resume_file')?.type).toBe('file');
    expect(byName.get('location')?.label).toBe('Location');
    expect(byName.get('demographic_gender')?.label).toBe('Gender');
    // hidden fields are not form fillables — never in the plan
    expect(parsed.fields.some((f) => f.type === 'hidden')).toBe(false);
  });

  it('tolerates a schema without the optional sections', () => {
    const parsed = parseGreenhouseSchema({ questions: [] });
    expect(parsed.fields).toEqual([]);
    expect(parseGreenhouseSchema({}).fields).toEqual([]);
    expect(parseGreenhouseSchema(null).fields).toEqual([]);
  });
});

describe('planFromSchema — the fill plan from metadata (profile > C.Q > library precedence)', () => {
  const PROFILE = { name: 'Test Candidate', email: 'cand@example.com', firstName: 'Test', lastName: 'Candidate' };

  it('maps the standard questions through the SAME field-mapping precedence', () => {
    const parsed = parseGreenhouseSchema({
      questions: [
        { label: 'First Name', required: true, fields: [{ name: 'first_name_field', type: 'input_text' }] },
        { label: 'Email', required: true, fields: [{ name: 'email_field', type: 'input_text' }] },
        { label: 'What is your nationality?', required: true, fields: [{ name: 'question_nat', type: 'input_text' }] }
      ]
    });
    const plan = planFromSchema(parsed, PROFILE, () => null);
    expect(plan.mapped.get('first_name_field')).toBe('Test');
    expect(plan.mapped.get('email_field')).toBe('cand@example.com');
    // nothing the sources answer stays unmapped for the page tiers
    expect(plan.unmappedIds).toContain('question_nat');
  });

  it('a library hit answers a custom question before the page opens', () => {
    const parsed = parseGreenhouseSchema({
      questions: [
        { label: 'Are you authorized to work in the United States?', required: true, fields: [{ name: 'question_auth', type: 'input_text' }] }
      ]
    });
    const plan = planFromSchema(parsed, PROFILE, (q) =>
      /authorized/i.test(q) ? 'Yes, authorized to work in the US' : null
    );
    expect(plan.mapped.get('question_auth')).toBe('Yes, authorized to work in the US');
    expect(plan.unmappedIds).not.toContain('question_auth');
  });
});