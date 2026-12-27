/**
 * r42 — per-application RESUME TAILORING (owner-approved).
 *
 * When an application runs and the preference is on, the job description and
 * the BASE resume go to the LLM; the output is a tailored resume (the
 * sections reordered, the matching skills emphasized, the summary adjusted
 * to the role). The TAILORED document is what attaches to the form and what
 * the review gate shows; the original file is NEVER modified.
 *
 * THE HARD CONSTRAINT — NO INVENTION: the LLM may only reorder, emphasize,
 * and rephrase what exists in the real resume. Every FACT in the tailored
 * output (the numbers, the years, the proper nouns, the technologies) must
 * appear in the base resume — enforced by `validateNoInvention` over the
 * parsed output, NOT trusted to the prompt. A violation → the tailoring is
 * rejected → the ORIGINAL resume attaches (never block an application on a
 * tailoring failure) and the review gate notes the fallback.
 *
 * The LLM seam is the same injected prompt→string contract the field
 * mapping uses (`llmCall`) — no new network stack (the undici pin stands).
 */

/** The tailored resume content (the sections + the summary). */
export interface TailoredResume {
  summary: string;
  sections: Array<{ heading: string; bullets: string[] }>;
}

export interface TailorInput {
  /** The base resume's parsed profile. */
  title: string;
  skills: string[];
  summary: string;
  /** The FULL base resume text — the traceability ground truth. */
  text: string;
  contactLine: string;
  /** The job description (the tailoring target). */
  jobDescription: string;
  jobTitle: string;
}

export interface TailorResult {
  ok: boolean;
  tailored: TailoredResume | null;
  /** The fallback reason when ok=false (the original attaches). */
  error?: string;
}

/** The fact tokens whose presence in the tailored output must trace to the
 * base resume: every digit run, the hyphenated/camel tech terms, and the
 * MID-SENTENCE capitalized words (the employers, the credentials, the
 * product names — sentence-initial caps excluded, they're just grammar).
 * The rephrasing words (the verbs, the connectives) are free — rephrasing
 * is the point. */
export function factTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const m of text.matchAll(/\d+/g)) tokens.push(m[0]);
  for (const m of text.matchAll(/\b[A-Za-z][A-Za-z0-9]*[-_.][A-Za-z0-9.-]+\b/g)) {
    if (!/^(https?|mailto)$/.test(m[0].toLowerCase())) tokens.push(m[0]);
  }
  for (const m of text.matchAll(/(?<![.!?]\s)(?<!^)\b[A-Z][A-Za-z0-9]+\b/gm)) {
    tokens.push(m[0].toLowerCase());
  }
  return tokens.map((t) => t.toLowerCase());
}

/** The minimal function-word set for the JD-only content-word audit (§2 of
 * the validator): words that may legitimately appear in a rephrase without
 * existing in the base. */
const FUNCTION_WORDS = new Set(
  ('this that with from your you our we are will the and for was were has have had been being its their they ' +
    'them then than that these those which what who whom whose when where while whilst also both each ' +
    'more most much many some such only just very well over under into onto upon about across after before ' +
    'between during through throughout under over against without within along among around because though ' +
    'although however therefore thus hence moreover furthermore additionally additionally role roles team teams ' +
    'work works working worked join joins joined opportunity opportunities looking look ideal candidate candidates ' +
    'strong stronger plus required require requires need needs using use used usage help helps helping ensure ensures ' +
    'ensure including include includes experience experiences year years skill skills able ability').split(' ')
);

/** TRUE when the tailored content introduces no invented facts:
 *  (a) every fact token (the numbers/years/tech terms/the mid-sentence
 *      capitalized words) traces to the base resume — case-insensitive;
 *  (b) at most ONE content word (≥4 chars, not a function word) may come
 *      from the JD without existing in the base — the single-word echoes are
 *      rephrasing; two or more mean the JD injected facts the base lacks.
 * The JD is deliberately NOT a fact source: it may emphasize, never supply. */
export function validateNoInvention(
  tailored: TailoredResume,
  base: { title: string; skills: string[]; summary: string; text: string },
  jobDescription: string
): boolean {
  const tailoredText = [
    tailored.summary,
    ...tailored.sections.flatMap((s) => [s.heading, ...s.bullets])
  ].join('\n');
  const baseCorpus = [base.title, base.skills.join(' '), base.summary, base.text].join('\n');
  const baseFacts = new Set(factTokens(baseCorpus));
  const capRe = /(?<![.!?]\s)(?<!^)\b[A-Z][A-Za-z0-9]+\b/gm; // the mid-sentence caps only — the same exclusion as factTokens
  // (a) the fact tokens trace to the base.
  for (const t of factTokens(tailoredText)) {
    if (!baseFacts.has(t)) return false;
  }
  // (a2) the JD's capitalized terms the tailored text echoes are facts too
  // (echoing a JD-only tech term by name is invention even when lowercase
  // extraction misses it).
  const jdCaps = new Set([...jobDescription.matchAll(capRe)].map((m) => m[0].toLowerCase()));
  for (const m of tailoredText.matchAll(capRe)) {
    const w = m[0].toLowerCase();
    if (jdCaps.has(w) && !baseFacts.has(w)) return false;
  }
  // (b) the JD-only content words: ≤ 1 tolerated (the single-word echo).
  const words = (t: string) =>
    new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !FUNCTION_WORDS.has(w)));
  const baseWords = words(baseCorpus);
  const jdWords = words(jobDescription);
  let jdOnly = 0;
  for (const w of words(tailoredText)) {
    if (!baseWords.has(w) && jdWords.has(w)) jdOnly++;
    if (jdOnly > 1) return false;
  }
  return true;
}

/** Parse the LLM's JSON reply into the tailored shape. Null on any
 * structural violation (the caller treats it as the fallback). */
export function parseTailoredReply(reply: string): TailoredResume | null {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  const p = parsed as { summary?: unknown; sections?: unknown };
  if (typeof p.summary !== 'string' || !Array.isArray(p.sections)) return null;
  const sections: TailoredResume['sections'] = [];
  for (const s of p.sections) {
    const sec = s as { heading?: unknown; bullets?: unknown };
    if (typeof sec.heading !== 'string' || !Array.isArray(sec.bullets)) return null;
    const bullets = sec.bullets.filter((b): b is string => typeof b === 'string');
    if (bullets.length === 0 || bullets.length !== sec.bullets.length) return null;
    sections.push({ heading: sec.heading, bullets });
  }
  if (sections.length === 0) return null;
  return { summary: p.summary, sections };
}

/** Build the tailoring prompt. The no-invention rule is stated TWICE (the
 * system instruction + the output contract) — the validator is the
 * enforcement, the prompt is the steering. */
export function buildTailorPrompt(input: TailorInput): string {
  return [
    'You tailor resumes for job applications. STRICT RULES:',
    '1. NEVER invent or add experience, employers, credentials, dates, numbers, tools, or skills that are not in the BASE RESUME below.',
    '2. You may ONLY: reorder sections, emphasize the base content that matches the job description, and lightly rephrase wording — every fact stays traceable to the base resume.',
    '3. Reply with ONLY a JSON object: {"summary": "...", "sections": [{"heading": "...", "bullets": ["...", ...]}]}',
    '',
    'JOB TITLE: ' + input.jobTitle,
    'JOB DESCRIPTION:',
    input.jobDescription,
    '',
    'BASE RESUME:',
    'Title: ' + input.title,
    'Skills: ' + input.skills.join(', '),
    'Summary: ' + input.summary,
    'Full text:',
    input.text
  ].join('\n');
}

/** The tailoring entry: the LLM step + the parse + the no-invention
 * validation. Any failure → {ok: false, error} — the caller attaches the
 * ORIGINAL resume and notes the fallback in the review gate. */
export async function tailorResume(
  input: TailorInput,
  llm: (prompt: string) => Promise<string>
): Promise<TailorResult> {
  try {
    const reply = await llm(buildTailorPrompt(input));
    const tailored = parseTailoredReply(reply);
    if (!tailored) {
      return { ok: false, tailored: null, error: 'the tailoring reply was not the expected JSON shape' };
    }
    if (!validateNoInvention(tailored, input, input.jobDescription)) {
      return {
        ok: false,
        tailored: null,
        error: 'the tailored content contained facts absent from the base resume (the no-invention constraint) — rejected'
      };
    }
    return { ok: true, tailored };
  } catch (err) {
    return { ok: false, tailored: null, error: String((err as Error).message ?? err) };
  }
}
