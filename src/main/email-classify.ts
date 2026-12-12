/**
 * Email classification for the inbox-watching feed (issue #114).
 *
 * Categories come straight from the spec. The prompt is sent through the
 * existing LLM gateway path (same as chat/resume) — email content goes to
 * NO other server (security requirement, issue #114).
 */

export const EMAIL_CATEGORIES = [
  'interview_invite',
  'recruiter_reply',
  'application_confirmation',
  'rejection',
  'offer',
  'other'
] as const;

export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

export interface EmailInput {
  subject: string;
  from: string;
  date: string;
  body: string;
}

const CATEGORY_LIST = EMAIL_CATEGORIES.join(' | ');

export function buildClassifyPrompt(email: EmailInput): string {
  return [
    'You classify job-search-related emails. Choose exactly ONE category from:',
    CATEGORY_LIST,
    '',
    'Reply with the category label ONLY — no explanation, no punctuation.',
    '',
    `From: ${email.from}`,
    `Subject: ${email.subject}`,
    `Date: ${email.date}`,
    '',
    'Body:',
    email.body.slice(0, 4000)
  ].join('\n');
}

export function parseClassification(text: string): EmailCategory {
  const t = String(text ?? '').toLowerCase();
  for (const cat of EMAIL_CATEGORIES) {
    if (t.includes(cat)) return cat;
  }
  return 'other';
}

/**
 * Classify one email via a chat-completion call (the existing gateway path).
 * Never throws: any failure classifies as 'other' so the feed keeps flowing.
 */
export async function classifyEmail(
  email: EmailInput,
  complete: (messages: Array<{ role: string; content: string }>) => Promise<string>
): Promise<EmailCategory> {
  try {
    const reply = await complete([
      { role: 'user', content: buildClassifyPrompt(email) }
    ]);
    return parseClassification(reply);
  } catch {
    return 'other';
  }
}
