/**
 * Chat-side job search trigger.
 *
 * Detects job-seeking intent in a user chat message, derives search keywords
 * from the message + parsed resume, and calls the existing jobpond:search
 * pipeline. No resume content leaves the device — only whitelisted search
 * parameters reach the network (see src/jobpond/client.js).
 */

import { hasAdviceShape } from './intent-router';

const JOB_INTENT = /\b(find|search|look(ing)?\s+for|show|get|got|any|apply|need|want|help me)\b[^.?!]*\b(jobs?|roles?|positions?|openings?|vacanc(y|ies)|gigs?|work)\b/i;
// also plain "find me software engineering roles" style without a verb:
const JOB_INTENT2 = /\b(jobs?|roles?|positions?|openings?)\b/i;

/**
 * Issue #265: management phrasings that merely CONTAIN a job noun must not
 * trip the legacy boolean — "GET rid of the jobs in the queue" matched
 * JOB_INTENT ("get" is a search-listed verb) and routed a queue-wipe into
 * the search pipeline, which auto-enqueues every fetched job (the reported
 * "queues MORE jobs"). Keep the verb lists in sync with the queue-management
 * verbs in intent-router.ts: any management verb + job noun is never a
 * search.
 */
const MANAGEMENT_GUARD = /\b(wipe|wiped|clear|cleared|clearing|empty|emptied|purge|purged|flush|flushed|halt|abort|kill|pause|stop|cancel|re-?include|un-?exclude|remove|removed?|deleted?|deleting|get\s+rid\s+of)\b[^.?!]*\b(jobs?|roles?|positions?|openings?|queues?|applications?|runs?|rows?)\b/i;
const MANAGEMENT_GUARD2 = /\b(jobs?|roles?|positions?|openings?|queues?|applications?|rows?)\b[^.?!]*\b(wipe|wiped|clear|cleared|cleared|empty|emptied|purged|flushed|reset|stopped|halted|removed|gone)\b/i;

/** True when the message is a queue-management ask, not a job search. */
export function isQueueManagementMessage(message: string): boolean {
  if (typeof message !== 'string') return false;
  return MANAGEMENT_GUARD.test(message) || MANAGEMENT_GUARD2.test(message);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'you', 'your', 'our', 'are', 'will', 'that',
  'this', 'from', 'have', 'has', 'was', 'not', 'but', 'all', 'who', 'any',
  'a', 'an', 'in', 'on', 'at', 'to', 'of', 'me', 'my', 'i', 'we', 'us',
  'find', 'search', 'show', 'get', 'looking', 'looking for', 'please', 'some',
  'job', 'jobs', 'role', 'roles', 'position', 'positions', 'opening',
  'openings', 'vacancy', 'vacancies', 'work', 'would', 'like', 'can', 'do',
  'near', 'me', 'around', 'remote', 'hybrid', 'onsite', 'full', 'time',
  'part', 'contract', 'help', 'want', 'need', 'apply', 'got', 'any'
]);

export interface ParsedResumeLite {
  title?: string;
  skills?: string[];
  summary?: string;
  text?: string;
}

// Issue #273: fresh-match asks ("find me new matches", "any new jobs?") —
// these are sweep requests, not keyword searches; recognized here so the
// legacy boolean gate (detectIntent || isJobIntent) fires the pipeline.
const FRESH_INTENT = /\b(new|fresh)\b[^.?!]*\b(matches?|jobs?|roles?|positions?|openings?|listings?)\b/i;

/** True when the chat message asks for fresh/new matches (sweep, not search). */
export function isFreshMatchIntent(message: string): boolean {
  if (typeof message !== 'string') return false;
  if (isQueueManagementMessage(message)) return false;
  return FRESH_INTENT.test(message) || /\bwhat'?s\s+new\b/i.test(message) || /\banything\s+new\b/i.test(message);
}

/** True when the chat message looks like a request to find jobs. */
export function isJobIntent(message: string): boolean {
  if (typeof message !== 'string') return false;
  // Issue #265: a management verb aimed at the queue is never a search —
  // checked before the broad JOB_INTENT patterns that match "get … jobs".
  if (isQueueManagementMessage(message)) return false;
  // Issue #375: an informational advice ask ("give me a list of tips for
  // staying organized during a job search") contains incidental job-search
  // phrasing — the legacy boolean would open the search pipeline gate. It
  // must reach the LLM instead.
  if (hasAdviceShape(message)) return false;
  // Issue #273: a fresh ask is a job request too (it routes via the fresh
  // intent in detectJobIntent; here it just opens the pipeline gate).
  return isFreshMatchIntent(message) || JOB_INTENT.test(message) || (JOB_INTENT2.test(message) && /\b(find|search|looking|show|any|got|get)\b/i.test(message));
}

/**
 * Bug 2: for resume-match intents, narrate a resume study in chat BEFORE the
 * search ("Studying your resume: title, key skills…"). Returns null when no
 * resume is stored — the pipeline then searches keywords from the message
 * alone, with no study line.
 */
export function resumeStudyNarration(
  resume: ParsedResumeLite | null
): string | null {
  if (!resume || typeof resume !== 'object') return null;
  const title = typeof resume.title === 'string' ? resume.title.trim() : '';
  const skills = Array.isArray(resume.skills)
    ? resume.skills.map((s) => String(s)).filter(Boolean)
    : [];
  if (!title && skills.length === 0 && !resume.summary) {
    return 'Studying your resume… it looks light on detail, so I\'ll search broadly and score what I find against it.';
  }
  const parts: string[] = ['Studying your resume…'];
  if (title) parts.push(`Profile: ${title}.`);
  if (skills.length > 0) parts.push(`Key skills: ${skills.slice(0, 6).join(', ')}.`);
  if (typeof resume.summary === 'string' && resume.summary.trim()) {
    parts.push(`Background: ${resume.summary.trim()}`);
  }
  return parts.join(' ');
}

/** Extract keyword phrases from the free-text part of the message. */
export function messageKeywords(message: string): string[] {
  const cleaned = (message || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, ' ');
  const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  // Prefer multi-word role phrases: "software engineering" beats "software".
  const phrases: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const bigram = `${tokens[i]} ${tokens[i + 1]}`;
    if (/\b(engineer|engineering|developer|design|designer|manager|analyst|analysts|marketing|data|science|scientist|support|sales|nurse|nursing|teacher|accountant|consultant)\b/.test(bigram)) {
      phrases.push(bigram);
    }
  }
  return [...new Set([...phrases, ...tokens])].slice(0, 8);
}

/**
 * Derive JobPond search keywords from the chat message, backed by the parsed
 * resume so searches stay relevant even when the message is vague.
 */
export function deriveSearchKeywords(message: string, resume: ParsedResumeLite | null): string[] {
  const fromMessage = messageKeywords(message);
  const fromResume: string[] = [];
  if (resume) {
    if (typeof resume.title === 'string' && resume.title.trim()) {
      fromResume.push(resume.title.trim().toLowerCase());
    }
    if (Array.isArray(resume.skills)) {
      // top few skills as keyword support, not noise
      fromResume.push(...resume.skills.slice(0, 3).map((s) => String(s).toLowerCase()));
    }
  }
  const merged: string[] = [];
  for (const k of [...fromMessage, ...fromResume]) {
    if (k && !merged.includes(k)) merged.push(k);
  }
  return merged.slice(0, 10);
}
