// Client-side fit scoring.
//
// Ranks JobPond jobs against a locally parsed resume. Runs entirely on the
// user's machine — no network, no data leaves the device.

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
    const overlap = matched.length / resumeTokens.size; // share of resume keywords present in the job
    score = Math.round(overlap * 100);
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
      score = Math.min(100, score + 10);
      reasons.push('job title matches resume title');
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
 * @returns {Array<job & {fit: {score: number, matchedKeywords: string[], reasons: string[]}}>}
 */
export function rankJobs(parsedResume, jobs) {
  if (!Array.isArray(jobs)) {
    throw new Error('rankJobs: jobs must be an array');
  }
  return jobs
    .map((job) => ({ ...job, fit: scoreJob(parsedResume, job) }))
    .sort((a, b) => b.fit.score - a.fit.score);
}
