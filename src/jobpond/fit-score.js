// Client-side fit scoring.
//
// Ranks JobPond jobs against a locally parsed resume. Runs entirely on the
// user's machine — no network, no data leaves the device.

// Issue #558 §2: the ORDER is the ranker blend — the server cross-encoder
// fit is a primary ranking signal, not decoration: final = 0.6*local +
// 0.4*fit_score when both exist; server score wins ties. The local SCORE
// itself (scoreJob) is unchanged — only the ordering below blends.
import { compareByBlend } from './rank-blend.js';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'you', 'your', 'our', 'are', 'will', 'that',
  'this', 'from', 'have', 'has', 'was', 'not', 'but', 'all', 'who', 'any',
  'job', 'role', 'work', 'team', 'teams', 'company', 'candidate', 'candidates',
  'experience', 'experiences', 'year', 'years', 'new', 'other', 'their',
]);

/** Extract lowercase word tokens, minus stop words and short tokens. */
export function extractKeywords(text) {
  if (typeof text !== 'string') return [];
  const seen = new Set();
  for (const raw of text.toLowerCase().match(/[a-z0-9+#.]+/g) || []) {
    const token = raw.replace(/^[.#+]+|[.#+]+$/g, '');
    if (token.length >= 2 && !STOP_WORDS.has(token)) seen.add(token);
  }
  return [...seen];
}

/**
 * Issue #112 defect 6: "WHY IT FITS" tags showed bare stopwords ("in") and
 * generic single words ("skills", "daily"). A matched keyword is only worth
 * showing as a tag when it is meaningful: not a stopword, long enough, and
 * not one of the generic filler words that match almost any posting.
 */
const WEAK_TAG_WORDS = new Set([
  'in', 'on', 'at', 'to', 'of', 'a', 'an', 'as', 'is', 'be', 'or', 'by',
  'skills', 'skill', 'daily', 'weekly', 'monthly', 'ability', 'abilities',
  'strong', 'plus', 'preferred', 'required', 'requirements', 'benefits',
  'office', 'must', 'etc', 'via', 'per', 'role', 'roles', 'using', 'use'
]);

/**
 * Issue #273: generic posting verbs. A job that says "build UIs with
 * TypeScript and React" is a TypeScript/React job — "build" must not dilute
 * how much of the posting is the candidate's own words. Used only for the
 * job-coverage half of the blend; never affects matched tags.
 */
const GENERIC_POSTING_WORDS = new Set([
  'build', 'building', 'work', 'working', 'works', 'help', 'helping',
  'join', 'looking', 'hire', 'hiring', 'want', 'wanted', 'need', 'needs',
  'seeking', 'apply', 'apply', 'love', 'passionate', 'fast-paced',
  'team', 'teams', 'company', 'candidate', 'role', 'roles', 'you', 'your'
]);

export function isTagWorthyKeyword(token) {
  if (typeof token !== 'string') return false;
  const t = token.toLowerCase().trim();
  if (t.length < 3) return false; // kills "in", "a", "of"…
  if (STOP_WORDS.has(t) || WEAK_TAG_WORDS.has(t)) return false;
  return true;
}

/** Keywords describing the candidate: resume title, skills, summary, raw text. */
export function resumeKeywords(parsedResume) {
  const r = parsedResume || {};
  const text = [
    typeof r.title === 'string' ? r.title : '',
    Array.isArray(r.skills) ? r.skills.join(' ') : '',
    typeof r.summary === 'string' ? r.summary : '',
    typeof r.text === 'string' ? r.text : '',
  ].join('\n');
  return extractKeywords(text);
}

/**
 * Issue #273 calibration (user directive): scores must be GENEROUS — a
 * genuinely relevant job (title overlap + a couple of skills) lands in the
 * 60–85 band instead of being crushed below 50. The raw keyword-overlap
 * share of a long resume rarely passes 50%, so the score blends:
 *
 *   - coverage: share of RESUME keywords found in the job (the old base)
 *   - job coverage: share of JOB keywords drawn from the resume — rewards
 *     jobs that are *about* the candidate's skills even when the resume is
 *     long (this is what lifts relevant jobs into the 60+ band)
 *   - title alignment bonus (+8, all resume-title words in the job title)
 *   - seniority contribution (see seniorityMatch — additive, never a filter)
 *
 * The score is a sorting signal + label, never a UI filter: every result is
 * shown regardless of score (no cutoff anywhere).
 */

/** Seniority bands recognized in job/resume titles. */
const SENIORITY_WORDS = {
  senior: ['senior', 'snr', 'staff', 'principal', 'lead', 'head', 'director', 'manager', 'architect'],
  junior: ['junior', 'jr', 'intern', 'trainee', 'graduate', 'entry', 'assistant']
};

/**
 * Map a title (or free text) to a seniority band: 'senior' | 'junior' |
 * 'lead' | 'mid'. "Head of X" / "Director" / "Manager" map to 'lead'.
 * Exported + pure so the UI can label and tests can pin it.
 * @param {string} text
 * @returns {'senior'|'junior'|'lead'|'mid'}
 */
export function seniorityBand(text) {
  const t = String(text ?? '').toLowerCase();
  if (!t) return 'mid';
  if (/\b(head|director|vp|chief)\b/.test(t)) return 'lead';
  for (const [band, words] of Object.entries(SENIORITY_WORDS)) {
    if (words.some((w) => new RegExp(`\\b${w}\\b`).test(t))) return band;
  }
  return 'mid';
}

/**
 * Compare the resume's implied seniority against a job's band.
 *
 * Resume expectation: years of experience in the text (<=2 → junior,
 * >=6 → senior) else the resume title's own band.
 *
 * @param {{title?: string, text?: string}} parsedResume
 * @param {{title: string}} job
 * @returns {'match'|'stretch'|'step-down'|'unknown'}
 */
export function seniorityMatch(parsedResume, job) {
  const r = parsedResume || {};
  const years = typeof r.text === 'string'
    ? (r.text.match(/\b(\d{1,2})\s*\+?\s*years?\b/i)?.[1] != null
      ? Number(r.text.match(/\b(\d{1,2})\s*\+?\s*years?\b/i)[1])
      : null)
    : null;
  const band = seniorityBand(job && job.title);
  if (years == null && !(typeof r.title === 'string' && r.title.trim())) return 'unknown';
  // <=2y junior, >=5y senior (the resume title's band can only agree or
  // refine; years on the page are the stronger signal).
  const expected = years != null
    ? (years <= 2 ? 'junior' : years >= 5 ? 'senior' : 'mid')
    : seniorityBand(r.title);
  if (expected === band) return 'match';
  const order = ['junior', 'mid', 'senior', 'lead'];
  if (order.indexOf(band) > order.indexOf(expected)) return 'stretch';
  return 'step-down';
}

/**
 * Score one job against a parsed resume.
 *
 * @param {{title?: string, skills?: string[], summary?: string, text?: string}} parsedResume
 * @param {{title: string, description?: string, location?: string, company?: string}} job
 * @returns {{score: number, matchedKeywords: string[], reasons: string[]}} score 0-100
 */
export function scoreJob(parsedResume, job) {
  const resumeTokens = new Set(resumeKeywords(parsedResume));
  const jobText = `${job && job.title ? job.title : ''} ${job && job.description ? job.description : ''}`;
  const jobTokens = new Set(extractKeywords(jobText));

  const matched = [...resumeTokens].filter((t) => jobTokens.has(t));

  const reasons = [];
  let score = 0;

  if (resumeTokens.size > 0 && jobTokens.size > 0) {
    // Issue #273: blend resume coverage with JOB coverage so a genuinely
    // relevant job reaches the 60-85 band even against a long resume.
    // Job coverage carries the weight and is measured over the job's
    // CONTENT tokens (generic posting verbs don't dilute it): a posting
    // that is mostly about the candidate's skills IS a strong match.
    const coverage = matched.length / resumeTokens.size; // share of resume keywords present in the job
    const contentTokens = [...jobTokens].filter((t) => !GENERIC_POSTING_WORDS.has(t) && !WEAK_TAG_WORDS.has(t));
    const jobCoverage = contentTokens.length > 0
      ? matched.filter((t) => contentTokens.includes(t)).length / contentTokens.length
      : 0;
    const blended = 0.3 * coverage + 0.7 * jobCoverage;
    score = Math.round(blended * 100);
    if (matched.length > 0) {
      reasons.push(`${matched.length} resume keyword${matched.length === 1 ? '' : 's'} found in job posting`);
    }
  } else {
    reasons.push('not enough information to score');
  }

  // Bonus: strong title match between resume title and job title.
  const resumeTitle = parsedResume && typeof parsedResume.title === 'string'
    ? parsedResume.title.toLowerCase()
    : '';
  const jobTitle = job && typeof job.title === 'string' ? job.title.toLowerCase() : '';
  if (resumeTitle && jobTitle) {
    const resumeTitleWords = resumeTitle.split(/\s+/).filter((w) => w.length >= 3);
    const hits = resumeTitleWords.filter((w) => jobTitle.includes(w)).length;
    if (resumeTitleWords.length > 0 && hits === resumeTitleWords.length) {
      score += 6;
      reasons.push('job title matches resume title');
    }
  }

  // Issue #273: seniority awareness — a reason line + small additive nudge,
  // NEVER a filter (a stretch job keeps its keyword score; the user triages).
  if (job && job.title) {
    const sen = seniorityMatch(parsedResume, job);
    if (sen === 'match') {
      score += 4;
      reasons.push(`seniority level fits (${seniorityBand(job.title)})`);
    } else if (sen === 'stretch') {
      reasons.push('role is a level above your profile — worth a look if you want to step up');
    } else if (sen === 'step-down') {
      reasons.push('role is a level below your profile');
    }
  }

  // Issue #273 calibration floor (user directive): a job that matches at
  // least 2 resume skills AND shares a title word with the resume is
  // genuinely relevant — it never scores below 62. Generous, encouraging
  // calibration; the score is a sorting signal, not a filter.
  if (parsedResume && Array.isArray(parsedResume.skills) && resumeTitle && jobTitle) {
    const jobLower = `${jobTitle} ${typeof job.description === 'string' ? job.description.toLowerCase() : ''}`;
    const skillHits = parsedResume.skills.filter((s) => {
      const skill = String(s ?? '').toLowerCase().trim();
      return skill.length >= 2 && jobLower.includes(skill);
    });
    const resumeTitleWords = resumeTitle.split(/\s+/).filter((w) => w.length >= 3);
    const titleAligned = resumeTitleWords.some((w) => jobTitle.includes(w));
    if (skillHits.length >= 2 && titleAligned) {
      if (score < 62) {
        score = 62;
        reasons.push('role aligns with your profile');
      }
    }
  }

  // Issue #112 defect 6: tags shown to the user are filtered to meaningful
  // tokens ("fewer but better"); matching itself uses the full set.
  const tagWorthy = matched.filter(isTagWorthyKeyword);
  return { score: Math.max(0, Math.min(100, score)), matchedKeywords: tagWorthy, reasons };
}

/**
 * Rank jobs against a parsed resume, best fit first.
 *
 * Issue #558 §2: the order is the ranker BLEND (compareByBlend), not the raw
 * local score — the server cross-encoder fit (fit_score / ce_fit_score on the
 * row, carried through the spread) is a primary ranking signal:
 * final = 0.6*local + 0.4*fit_score when both exist; server score wins ties.
 * Stable sort: rows with neither score keep arrival order.
 *
 * @returns {Array<job & {fit: {score: number, matchedKeywords: string[], reasons: string[]}}>}
 */
export function rankJobs(parsedResume, jobs) {
  if (!Array.isArray(jobs)) {
    throw new Error('rankJobs: jobs must be an array');
  }
  return jobs
    .map((job) => ({ ...job, fit: scoreJob(parsedResume, job) }))
    .sort(compareByBlend);
}

/**
 * Issue #420: "find me frontend jobs" ranked backend/AI roles top-3 while
 * the actual frontend roles landed ~16-18 — "best-fit first" only weighs the
 * RESUME, never the query's own noun. For a keyword search the displayed
 * order must primarily reflect the query: the query's tokens scored against
 * each job, with TITLE/ROLE overlap weighted highest, then company, then a
 * weak description hit.
 *
 * Returns null when the query has no usable tokens (keyword-less flows keep
 * the pure resume ordering).
 *
 * @param {string[] | string} queryTerms the search keywords
 * @param {{title?: string, company?: string, description?: string}} job
 * @returns {number | null} 0 when the query tokens match nothing
 */
export function queryRelevanceScore(queryTerms, job) {
  const text = Array.isArray(queryTerms) ? queryTerms.join(' ') : String(queryTerms ?? '');
  const qTokens = extractKeywords(text);
  if (qTokens.length === 0) return null;
  const title = job && typeof job.title === 'string' ? job.title.toLowerCase() : '';
  const company = job && typeof job.company === 'string' ? job.company.toLowerCase() : '';
  const description = job && typeof job.description === 'string' ? job.description.toLowerCase() : '';
  let score = 0;
  for (const t of qTokens) {
    if (title && title.includes(t)) score += 10;
    else if (company && company.includes(t)) score += 4;
    else if (description && description.includes(t)) score += 2;
  }
  return score;
}

/**
 * Issue #420: order keyword-search results for presentation. The query
 * relevance (title/role token overlap weighted highest) is the PRIMARY sort
 * key; the resume fit score only breaks ties, so within an equally relevant
 * set "best-fit first" still holds. Jobs matching no query token keep their
 * resume-fit order among themselves.
 *
 * @param {string[] | string} queryTerms
 * @returns {Array<job & {queryRelevance: number | null}>}
 */
export function rankJobsByQuery(queryTerms, jobs) {
  if (!Array.isArray(jobs)) {
    throw new Error('rankJobsByQuery: jobs must be an array');
  }
  // Issue #558 §2: the fit tiebreak is the ranker BLEND (server score wins
  // ties), not the raw local score.
  return jobs
    .map((job) => ({ ...job, queryRelevance: queryRelevanceScore(queryTerms, job) }))
    .sort(
      (a, b) =>
        (b.queryRelevance ?? -1) - (a.queryRelevance ?? -1) || compareByBlend(a, b)
    );
}
