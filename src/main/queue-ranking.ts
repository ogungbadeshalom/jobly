// Issue #155 — queue ranking by fit: score queued jobs against the profile
// before applying, run best-fit first.
//
// Deterministic-first architecture (per the issue): a keyword-overlap
// heuristic scores EVERY job locally with zero network/vision/model
// dependency; an injectable `modelScorer` seam is the integration point for
// the People-Search-Job-Ranker cross-encoder (forked, intended scorer). When
// the model is unavailable (offline / no service / throws / returns null) the
// heuristic result stands — scoring NEVER fails a run.
//
// The keyword extractor mirrors src/jobpond/fit-score.js (same token rules)
// so "fit%" in the queue and "fit" in the job pond agree. Heuristic
// adapted to ProfileData (title/skills/summary) rather than raw resume text.

export type LocationMode = 'remote' | 'hybrid' | 'onsite';

/** Profile slice the ranker needs. Structural superset of ProfileData. */
export interface RankProfile {
  title?: string;
  skills?: string[];
  summary?: string;
  /** Where the candidate is based (city/region), when known. */
  location?: string;
  /** How the candidate wants to work. Unknown → no location filtering. */
  locationMode?: LocationMode;
}

export interface RankableJob {
  id: string;
  title: string;
  company: string;
  /** Posting text (description/body). Absent on minimal rows — scoring degrades gracefully. */
  description?: string;
  location?: string;
}

export interface RankedJob extends RankableJob {
  /** 0-100 fit score actually used for ordering (heuristic or model). */
  fitPercent: number;
  /** True when the deterministic pre-filter sunk this job (hard-ish mismatch). */
  sunk: boolean;
  /** 0-based position in the final run order (set by rankForRun). */
  runOrder?: number;
}

/** Verdict of the deterministic pre-filter, applied BEFORE any scoring. */
export type PreFilterVerdict = 'pass' | 'drop' | 'sink';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'you', 'your', 'our', 'are', 'will', 'that',
  'this', 'from', 'have', 'has', 'was', 'not', 'but', 'all', 'who', 'any',
  'job', 'role', 'work', 'team', 'teams', 'company', 'candidate', 'candidates',
  'experience', 'experiences', 'year', 'years', 'new', 'other', 'their',
  'senior', 'junior', 'staff', 'principal', 'engineer', 'developer', 'level',
  'remote', 'hybrid', 'onsite', 'office'
]);

/** Tokens that signal a seniority level, ordered low → high. */
const SENIORITY_ORDER = ['intern', 'junior', 'associate', 'mid', 'senior', 'staff', 'principal', 'distinguished'];

/** Extract lowercase word tokens minus stop words (same rules as fit-score.js). */
function tokens(text: string): Set<string> {
  const out = new Set<string>();
  if (typeof text !== 'string') return out;
  for (const raw of text.toLowerCase().match(/[a-z0-9+#.]+/g) || []) {
    const token = raw.replace(/^[.#+]+|[.#+]+$/g, '');
    if (token.length >= 2 && !STOP_WORDS.has(token)) out.add(token);
  }
  return out;
}

/** The candidate's own keywords: title + skills + summary. */
function profileTokens(profile: RankProfile | null): Set<string> {
  if (!profile) return new Set();
  const text = [
    typeof profile.title === 'string' ? profile.title : '',
    Array.isArray(profile.skills) ? profile.skills.join(' ') : '',
    typeof profile.summary === 'string' ? profile.summary : ''
  ].join('\n');
  return tokens(text);
}

function profileSkillTokens(profile: RankProfile | null): Set<string> {
  if (!profile || !Array.isArray(profile.skills)) return new Set();
  const out = new Set<string>();
  for (const s of profile.skills) {
    const t = String(s ?? '').toLowerCase().trim();
    if (t) out.add(t);
  }
  return out;
}

/** Seniority level of a title, or -1 when undetectable. */
function seniorityOf(title: string): number {
  const t = (title ?? '').toLowerCase();
  if (!t) return -1;
  // 'mid' is only a level when spoken as "mid-level"/"mid-senior" — a bare
  // "mid" inside words (e.g. "middle") still counts via word boundary below.
  let best = -1;
  for (let i = 0; i < SENIORITY_ORDER.length; i++) {
    const word = SENIORITY_ORDER[i];
    if (new RegExp(`\\b${word}\\b`).test(t)) best = i;
  }
  return best;
}

const REMOTE_RE = /\bremote\b|work from home|anywhere|distributed/i;

/**
 * Deterministic pre-filter — runs BEFORE any scoring/model call.
 *  - 'drop': location-mode conflict that can never work (e.g. the candidate
 *    works onsite in Chicago; the job is in Tokyo). Dropped entirely.
 *  - 'sink': seniority way off (≥2 levels) or zero title/skills overlap.
 *    Kept but ordered last.
 *  - 'pass': no hard mismatch. Missing signal NEVER drops (conservative).
 */
export function preFilter(job: RankableJob, profile: RankProfile | null): PreFilterVerdict {
  if (!job || !profile) return 'pass';

  // ── Location-mode conflict (drop-grade) ──
  const jobLoc = (job.location ?? '').trim();
  const jobIsRemote = REMOTE_RE.test(jobLoc) || (jobLoc === '' && REMOTE_RE.test(job.description ?? ''));
  const mode = profile.locationMode;
  if (mode === 'onsite' && !jobIsRemote && jobLoc) {
    // Candidate needs onsite near them; a job in a different metro cannot work.
    const profileCity = (profile.location ?? '').toLowerCase();
    const profileCityCore = profileCity.split(/[,\s]+/)[0] ?? '';
    const jobCityCore = jobLoc.toLowerCase().split(/[,\s]+/)[0] ?? '';
    const samePlace =
      profileCityCore !== '' &&
      jobCityCore !== '' &&
      profileCityCore === jobCityCore;
    if (!samePlace) return 'drop';
  }

  // ── Seniority gap (sink-grade) ──
  // Only sink on an EXPLICIT level conflict (both titles name a level, gap
  // ≥2). An unmarked title ("Frontend Developer") is genuinely ambiguous —
  // it often means senior too — so it never triggers the sink; the keyword
  // score handles the middle ground. "Junior X" vs "Principal X" is the
  // gap the issue means by "seniority way off".
  const want = seniorityOf(profile.title ?? '');
  const got = seniorityOf(job.title ?? '');
  if (want >= 0 && got >= 0 && Math.abs(want - got) >= 2) return 'sink';

  // ── Zero overlap (sink-grade) ──
  const pSkills = profileSkillTokens(profile);
  if (pSkills.size > 0) {
    const jobText = `${job.title ?? ''} ${job.description ?? ''}`.toLowerCase();
    const hits = [...pSkills].filter((s) => jobText.includes(s));
    // None of the candidate's actual skills appear anywhere in the posting.
    if (hits.length === 0) {
      // But only sink when the job text is substantive (a bare title with no
      // description is not enough signal to call it zero-overlap).
      if (jobText.trim().length >= 20) return 'sink';
    }
  }

  return 'pass';
}

/**
 * Cheap keyword-overlap heuristic (the fallback AND the deterministic base
 * layer). Title+description ∩ profile terms → 0-100. Same token discipline
 * as jobpond/fit-score.js. Never throws.
 */
export function heuristicScore(job: RankableJob, profile: RankProfile | null): number {
  if (!job || !profile) return 0;
  const pt = profileTokens(profile);
  if (pt.size === 0) return 0;
  const jobTokens = tokens(`${job.title ?? ''}\n${job.description ?? ''}`);
  if (jobTokens.size === 0) return 0;

  const matched = [...pt].filter((t) => jobTokens.has(t));
  let score = Math.round((matched.length / pt.size) * 100);

  // Title bonus: the profile title's meaningful words all appearing in the
  // job title is a strong signal (mirrors fit-score.js's title bonus).
  const title = (profile.title ?? '').toLowerCase();
  const jobTitle = (job.title ?? '').toLowerCase();
  if (title && jobTitle) {
    const words = title.split(/\s+/).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    const hits = words.filter((w) => jobTitle.includes(w)).length;
    if (words.length > 0 && hits === words.length) score = Math.min(100, score + 10);
  }

  return Math.max(0, Math.min(100, score));
}

/** Model scorer seam: return 0-100, or null when the model cannot score. */
export type ModelScorer = (job: RankableJob, profile: RankProfile) => Promise<number | null>;

export interface ScoreOptions {
  /**
   * The People-Search-Job-Ranker cross-encoder when reachable. Null/throwing
   * results fall back to the heuristic per job — scoring never fails a run.
   */
  modelScorer?: ModelScorer;
}

/**
 * Score + rank a job list. Deterministic pre-filter first: 'drop' jobs are
 * excluded, 'sink' jobs are kept but flagged and ordered after all pass jobs.
 * Within each group: model score when available, else heuristic. Ties break
 * by original order (stable).
 */
export function scoreQueue(
  jobs: RankableJob[],
  profile: RankProfile | null,
  opts: ScoreOptions = {}
): RankedJob[] {
  const sink: RankedJob[] = [];
  const pass: RankedJob[] = [];
  for (const job of jobs ?? []) {
    const verdict = preFilter(job, profile);
    if (verdict === 'drop') continue;
    const base = heuristicScore(job, profile);
    (verdict === 'sink' ? sink : pass).push({ ...job, fitPercent: base, sunk: verdict === 'sink' });
  }
  const order = { pass: 0, sink: 1 } as const;
  const original = new Map((jobs ?? []).map((j, i) => [j.id, i]));
  return [...pass, ...sink].sort(
    (a, b) =>
      order[a.sunk ? 'sink' : 'pass'] - order[b.sunk ? 'sink' : 'pass'] ||
      b.fitPercent - a.fitPercent ||
      (original.get(a.id) ?? 0) - (original.get(b.id) ?? 0)
  );
}

/** Async variant that consults the model scorer per job (fallback per job). */
export async function scoreQueueAsync(
  jobs: RankableJob[],
  profile: RankProfile | null,
  opts: ScoreOptions = {}
): Promise<RankedJob[]> {
  const ranked = scoreQueue(jobs, profile, opts);
  if (!opts.modelScorer || !profile) return ranked;
  const result: RankedJob[] = [];
  for (const job of ranked) {
    try {
      const modelScore = await opts.modelScorer(job, profile);
      if (typeof modelScore === 'number' && Number.isFinite(modelScore)) {
        result.push({ ...job, fitPercent: Math.max(0, Math.min(100, Math.round(modelScore))) });
        continue;
      }
    } catch {
      // model unavailable for this job — heuristic result stands
    }
    result.push(job);
  }
  return result;
}

/**
 * THE RUN ORDER (issue #155 #3): pinned jobs first (user override), then
 * best-fit. Pass-through convenience over scoreQueueAsync.
 */
export async function rankForRun(
  jobs: RankableJob[],
  profile: RankProfile | null,
  pinnedJobIds: Set<string> = new Set(),
  opts: ScoreOptions = {}
): Promise<RankedJob[]> {
  const ranked = await scoreQueueAsync(jobs, profile, opts);
  const original = new Map((jobs ?? []).map((j, i) => [j.id, i]));
  const pinned = ranked.filter((r) => pinnedJobIds.has(r.id));
  const rest = ranked.filter((r) => !pinnedJobIds.has(r.id));
  return [...pinned, ...rest].map((r, i) => ({ ...r, runOrder: i }));
}
