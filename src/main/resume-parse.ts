/**
 * Resume text -> profile extraction.
 *
 * Pure, explainable heuristics — no ML, no network. Given the plain text of a
 * resume, derive { title, skills, summary, text }. Everything runs locally;
 * nothing leaves the device (VISION.md privacy contract).
 */

export interface ResumeProfile {
  title: string;
  skills: string[];
  summary: string;
  text: string;
  /** Contact details extracted from the resume text (may be empty strings). */
  name: string;
  email: string;
  phone: string;
}

/** Skill keyword list — kept deliberately small and explainable. */
const SKILL_KEYWORDS: string[] = [
  // languages
  'javascript', 'typescript', 'python', 'java', 'c#', 'c++', 'go', 'rust',
  'ruby', 'php', 'swift', 'kotlin', 'sql', 'bash', 'html', 'css', 'r',
  // web / frontend
  'react', 'vue', 'angular', 'svelte', 'next.js', 'node.js', 'express',
  'redux', 'tailwind', 'graphql', 'rest', 'webpack', 'vite',
  // data / backend
  'postgresql', 'mysql', 'sqlite', 'mongodb', 'redis', 'kafka', 'docker',
  'kubernetes', 'terraform', 'aws', 'azure', 'gcp', 'ci/cd', 'git',
  'linux', 'nginx',
  // practices / roles
  'agile', 'scrum', 'jest', 'vitest', 'playwright', 'cypress',
  'machine learning', 'data analysis', 'figma', 'excel', 'power bi',
  'tableau', 'seo', 'marketing', 'sales', 'customer service',
  'project management', 'product management', 'stakeholder',
];

/** Section headers whose content usually names the person's role. */
const TITLE_HEADERS = /^(professional\s+)?(summary|profile|objective)\b/i;
const EXPERIENCE_HEADERS = /^(work\s+|professional\s+|employment\s+)?(experience|history)\b/i;
const SKILLS_HEADERS = /^(technical\s+)?(skills|competencies|technologies|tech\s+stack)\b/i;
const SUMMARY_HEADERS = /^(summary|profile|objective|about\s+me)\b/i;

export function normalizeText(raw: string): string {
  return (raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Pull the candidate's job title: a Skills/Summary-adjacent line, or first line. */
export function extractTitle(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return '';

  // 1. The line right under a SUMMARY/PROFILE/OBJECTIVE header often states the role.
  const roleWord = /\b(engineer|developer|designer|manager|analyst|architect|consultant|technician|specialist|administrator)\b/i;
  for (let i = 0; i < lines.length - 1; i++) {
    if (TITLE_HEADERS.test(lines[i])) {
      const next = lines[i + 1];
      if (next && roleWord.test(next) && next.length <= 80) return next;
    }
  }
  // 2. Otherwise the first line that looks like a role (occupation word, short).
  const hit = lines.find((l) => roleWord.test(l) && l.length <= 60 && !/^[A-Z][A-Z &/,-]{2,}$/.test(l));
  if (hit) return hit;
  // 3. Fall back to the first line if it looks like a bare title.
  const first = lines[0];
  if (first.length <= 60 && !/[@\d]{3,}/.test(first)) return first;
  return first;
}

/**
 * Extract skills: match the keyword list against the SKILLS section if one
 * exists, otherwise against the whole text. Returns the canonical keyword
 * (lowercase) so output is deterministic and explainable.
 */
export function extractSkills(text: string): string[] {
  const lines = text.split('\n').map((l) => l.trim());
  let searchScope = text;
  const skillsIdx = lines.findIndex((l) => SKILLS_HEADERS.test(l));
  if (skillsIdx !== -1) {
    // Skills section runs until the next ALL-CAPS-ish header line.
    const end = lines.findIndex(
      (l, i) => i > skillsIdx + 1 && /^[A-Z][A-Z &/,-]{2,}$/.test(l.replace(/\n/g, ''))
    );
    searchScope = lines
      .slice(skillsIdx, end === -1 ? lines.length : end)
      .join(' ');
  }

  const lower = ` ${searchScope.toLowerCase()} `;
  const found: string[] = [];
  for (const skill of SKILL_KEYWORDS) {
    // word-boundary-ish match; escaped, allows . and # and / inside the skill
    const pattern = new RegExp(
      `(^|[^a-z0-9])${skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`,
      'i'
    );
    if (pattern.test(lower)) found.push(skill);
  }
  return found;
}

/** Extract a short summary: text under a Summary/Profile/Objective header. */
export function extractSummary(text: string): string {
  const lines = text.split('\n').map((l) => l.trim());
  const idx = lines.findIndex((l) => SUMMARY_HEADERS.test(l));
  if (idx === -1) return '';
  const out: string[] = [];
  for (let i = idx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) break;
    if (/^[A-Z][A-Z &/,-]{2,}$/.test(line)) break; // next section header
    out.push(line);
    if (out.join(' ').length > 400) break;
  }
  return out.join(' ').trim();
}

// ── Contact extraction (polish round) ────────────────────────────────────

export function extractEmail(text: string): string {
  const m = text.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\b/);
  return m ? m[0].toLowerCase() : '';
}

/** Phone incl. international formats: +44 20 7946 0958, (555) 123-4567, 555.123.4567 ext. 12 */
export function extractPhone(text: string): string {
  const patterns = [
    /\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]?\d{2,4}){1,4}(?:\s*(?:ext\.?|x\.?)\s*\d{1,6})?/,
    /(?:\(\d{3}\)[\s.-]?|\b\d{3}[\s.-])\d{3}[\s.-]?\d{4}(?:\s*(?:ext\.?|x\.?)\s*\d{1,6})?/
  ];
  const prefix = /(?:\b(?:phone|tel|mobile|cell)\s*[:：]?\s*)?/;
  for (const p of patterns) {
    const m = text.match(new RegExp(prefix.source + p.source, 'i'));
    if (m) {
      // Trim leading label like "Phone:" if captured
      return m[0].replace(/^\s*(?:phone|tel|mobile|cell)\s*[:：]?\s*/i, '').trim();
    }
  }
  return '';
}

/**
 * The candidate's name: a "Name:"/"Full Name:" labeled line, else the first
 * non-heading line of the resume (resumes start with the owner's name).
 */
export function extractName(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // 1. Explicit label.
  for (const line of lines.slice(0, 20)) {
    const m = line.match(/^(?:full[\s_-]*)?name\s*[:：]\s*(.+)$/i);
    if (m && m[1].trim()) return m[1].trim();
  }
  // 2. First non-heading line that isn't an email/phone/title section marker.
  for (const line of lines.slice(0, 5)) {
    if (/@/.test(line)) continue;
    if (/\d{3,}/.test(line)) continue;
    if (TITLE_HEADERS.test(line) || SKILLS_HEADERS.test(line) || EXPERIENCE_HEADERS.test(line)) continue;
    if (/^[A-Z][A-Z &/,-]{2,}$/.test(line) && line.length > 3) continue; // ALL-CAPS section header
    // Sentence-like lines (under a header, e.g. summary text) are not names.
    if (/[.;]$/.test(line) || line.split(' ').length > 5 || line.length > 60) continue;
    return line;
  }
  return '';
}

/**
 * Derive a profile from plain resume text.
 */
export function deriveProfile(rawText: string): ResumeProfile {
  const text = normalizeText(rawText);
  return {
    title: extractTitle(text),
    skills: extractSkills(text),
    summary: extractSummary(text),
    name: extractName(text),
    email: extractEmail(text),
    phone: extractPhone(text),
    text,
  };
}
