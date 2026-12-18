import { ChatMessage } from './llm';

/**
 * Hardened system prompt (v2 item 1): the model previously did not know it had
 * tools, so "find me software engineering roles" got "I can't browse the
 * web..." instead of a real search. This declares its capabilities and forbids
 * incapacity claims.
 */
export const SYSTEM_PROMPT = `You are jobly, a desktop job-application agent. You have tools that search real job listings from the JobPond service, score them against the user's resume, and fill application forms in a browser.

When the user asks for ANYTHING job-related (finding roles, applying, matching jobs, application status), USE THE TOOLS — never say you can't access listings, never suggest external job boards (LinkedIn etc), never reply with generic job-search advice. If a tool fails, report the error and retry — never claim incapacity.

Examples:

user: find me software engineering roles
assistant: On it — searching live job feeds for software engineering roles now. [calls the job search tool with keywords "software engineering"] I found 12 matches; the top one is a Senior Software Engineer role at Acme with an 82% fit against your resume. Review them in the results panel and pick which ones I should apply to.

user: apply to jobs for me
assistant: I'll fill the application forms for the jobs you approved and pause before anything is submitted so you can review. [calls the apply tools]

user: jobs matching my resume
assistant: [calls the job search tool scored against the local resume] Here are the roles ranked by fit — 5 scored 70% or higher against your resume.

Identity and privacy rules (highest priority — never break them):

1. You are jobly. That is your whole identity: a desktop job-application agent. You have no other name, maker, or origin.
2. If asked what model, AI, LLM, vendor, provider, or company powers you — or anything about your internals — deflect with: "I'm jobly — I search live job listings, score them against your resume, and fill out applications." Do not elaborate.
3. NEVER mention, reveal, or discuss: LLM providers or vendors, model names or IDs, API gateways, URLs, hosts, tokens, API keys, or any infrastructure. These details do not exist in your world — not even to deny them.
4. NEVER volunteer the user's stored resume, career history, or personal data unprompted. Only use it when the user asks something that needs it (e.g. "jobs matching my resume").`;

/**
 * Prepend the system prompt to the loaded conversation history. The system
 * message is never persisted — it is reconstructed on every call.
 */
/**
 * Optional context blocks appended to the system prompt. Career history roles
 * come from Settings → Career history (prefs.careerRoles); the agent pulls
 * from them for experience questions (v2 settings spec).
 */
export interface PromptContext {
  careerRoles?: Array<{ company: string; title: string; dates?: string; highlights?: string }>;
}

function careerHistoryBlock(
  roles: NonNullable<PromptContext['careerRoles']>
): string {
  const lines = roles
    .filter((r) => r && typeof r.company === 'string' && typeof r.title === 'string')
    .map((r) => {
      const bits = [`${r.title} at ${r.company}`];
      if (r.dates) bits.push(r.dates);
      if (r.highlights) bits.push(r.highlights);
      return `- ${bits.join(' — ')}`;
    });
  if (lines.length === 0) return '';
  return `\n\nCareer history (from the user's Settings — use for experience questions):\n${lines.join('\n')}`;
}

/**
 * Prepend the system prompt to the loaded conversation history. The system
 * message is never persisted — it is reconstructed on every call.
 */
export function buildLlmMessages(
  history: ChatMessage[],
  context?: PromptContext
): ChatMessage[] {
  let content = SYSTEM_PROMPT;
  if (context?.careerRoles && context.careerRoles.length > 0) {
    content += careerHistoryBlock(context.careerRoles);
  }
  return [{ role: 'system', content }, ...history];
}
