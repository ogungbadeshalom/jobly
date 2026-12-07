import { ChatStore, MessageRow } from './db';
import { streamChat, ChatMessage } from './llm';
import { buildLlmMessages, PromptContext } from './system-prompt';
import { detectJobIntent } from './intent-router';

/** Result of the job-search pipeline (mirrors what 'jobs:results' carries). */
export interface JobSearchOutcome {
  jobs?: unknown[];
  error?: string;
}

export interface ChatStreamHandlers {
  onDelta: (conversationId: number, delta: string) => void;
  /** Emitted for pipeline progress ("Searching job feeds…") to show in chat. */
  onStatus?: (conversationId: number, text: string) => void;
  /**
   * v2 QA defect 1: when set, job-intent messages run this pipeline INSTEAD of
   * the LLM — the LLM never sees the message, so it can never race the
   * pipeline with an "I can't pull live job listings" refusal.
   */
  jobSearch?: (text: string, onStatus: (s: string) => void) => Promise<JobSearchOutcome>;
  /** Intent predicate override (index.ts adds its legacy isJobIntent patterns). */
  detectIntent?: (text: string) => boolean;
  /** Optional Settings-derived context (career history roles) for the system prompt. */
  context?: PromptContext;
}

/**
 * Deterministic post-pipeline narration for job-intent messages. Never claims
 * incapacity — it describes what the pipeline actually did and where the
 * results are.
 */
export function jobSearchNarration(outcome: JobSearchOutcome): string {
  if (outcome.error) {
    return `The job search hit a problem: ${outcome.error}. Use "Try again" in the Jobs panel — I kept your keywords.`;
  }
  const jobs = (outcome.jobs ?? []) as Array<{ title?: string; fit?: { score?: number } }>;
  const n = jobs.length;
  if (n === 0) {
    return 'I searched the job feeds but nothing matched those keywords this time. Try naming the role or a location, e.g. "find me remote TypeScript roles".';
  }
  const best = jobs.find((j) => j?.fit && typeof j.fit.score === 'number');
  const top = best ? ` The strongest match so far is ${best.title ?? 'untitled role'} at ${best.fit!.score}%.` : '';
  return `I searched the job feeds and found ${n} role${n === 1 ? '' : 's'} for you.${top} They're in the "Jobs found for you" panel. I'll work through these in order — use 'Don't apply' on any you want me to skip.`;
}

/**
 * Handle a chat send: persist the user message, stream the assistant reply,
 * persist the assistant message on completion. Returns the full reply.
 * Job-intent messages with a `jobSearch` handler run the deterministic
 * pipeline instead of the LLM (v2 QA defect 1) and return narration.
 */
export interface ChatSendResult {
  assistant: MessageRow;
  user: MessageRow;
  /** Set when the message was routed to the job pipeline (no LLM call). */
  jobSearch: { outcome: JobSearchOutcome; statuses: string[] } | null;
}

/**
 * Handle a chat send: persist the user message, stream the assistant reply,
 * persist the assistant message on completion. Returns the full reply.
 * Job-intent messages with a `jobSearch` handler run the deterministic
 * pipeline instead of the LLM (v2 QA defect 1) and return narration.
 */
export async function handleChatSend(
  store: ChatStore,
  conversationId: number,
  userText: string,
  handlers: ChatStreamHandlers
): Promise<ChatSendResult> {
  const user = store.appendMessage(conversationId, 'user', userText);
  store.maybeAutoTitle(conversationId, userText);

  // v2 QA defect 1: route job-intent messages to the pipeline and return —
  // the LLM must NOT also reply (it would race the modal with a refusal).
  const isJobIntent = handlers.detectIntent
    ? handlers.detectIntent(userText)
    : detectJobIntent(userText) !== null;
  if (handlers.jobSearch && isJobIntent) {
    const statuses: string[] = [];
    const outcome = await handlers.jobSearch(userText, (s) => {
      statuses.push(s);
      handlers.onStatus?.(conversationId, s);
    });
    const narration = jobSearchNarration(outcome);
    const assistant = store.appendMessage(conversationId, 'assistant', narration);
    return { assistant, user, jobSearch: { outcome, statuses } };
  }

  const history = store.loadMessages(conversationId);
  // System prompt is prepended here (not persisted) so the model always knows
  // it has tools — see system-prompt.ts.
  const llmMessages: ChatMessage[] = buildLlmMessages(
    history.map((m) => ({ role: m.role, content: m.content })),
    handlers.context
  );

  let assistantText = '';
  try {
    await streamChat(llmMessages, (delta) => {
      assistantText += delta;
      handlers.onDelta(conversationId, delta);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // v0.3.1 gateway model: gateway-unreachable / busy never surfaces as a
    // raw IPC error dump — it degrades gracefully into friendly narration
    // (same pattern as the "⚠️ Job feed unreachable" mock-feed warning).
    if (/gateway|LLM gateway|429|busy/i.test(message)) {
      const busy = /429|busy/i.test(message);
      const narration = busy
        ? 'AI is busy right now (the gateway is rate-limiting requests) — try again in a moment.'
        : '⚠️ AI gateway unreachable — I can\'t reply right now. Your message is saved; please try again shortly.';
      const partial = assistantText.length > 0 ? assistantText : narration;
      const assistant = store.appendMessage(conversationId, 'assistant', partial);
      return { assistant, user, jobSearch: null };
    }
    // Mid-stream failure: whatever was already streamed to the user must be
    // persisted, otherwise a reload shows the question with no reply at all.
    if (assistantText.length > 0) {
      store.appendMessage(conversationId, 'assistant', assistantText);
    }
    throw err;
  }

  const assistant = store.appendMessage(conversationId, 'assistant', assistantText);
  return { assistant, user, jobSearch: null };
}
