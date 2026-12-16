import { ChatStore, MessageRow } from './db';
import { streamChat, ChatMessage } from './llm';
import { buildLlmMessages, PromptContext } from './system-prompt';
import { detectJobIntent, JobIntent } from './intent-router';
import { scrubPrivacyViolations } from './privacy-guard';

/** Result of the job-search pipeline (mirrors what 'jobs:results' carries). */
export interface JobSearchOutcome {
  jobs?: unknown[];
  error?: string;
}

/** Result of the apply-run starter (mirrors apply:start's reply shape). */
export interface ApplyStartOutcome {
  ok: boolean;
  started?: boolean;
  /** Number of jobs the run will work through (0 when the queue is empty). */
  queued?: number;
  blocked?: string[];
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
  /**
   * Autonomy fix: when set, apply-intent messages ("apply to the best-fit
   * jobs in my queue") START the apply run through this handler instead of
   * running a redundant job search. When unset, apply intent falls back to a
   * clarifying reply — never silence after an announcement.
   */
  applyIntent?: (text: string) => Promise<ApplyStartOutcome> | ApplyStartOutcome;
  /** Intent predicate override (index.ts adds its legacy isJobIntent patterns). */
  detectIntent?: (text: string) => boolean;
  /** Optional Settings-derived context (career history roles) for the system prompt. */
  context?: PromptContext;
  /**
   * Fix 1 (activity on ALL chat turns): when set, EVERY turn — including short
   * conversational replies — emits activity events through the same
   * agent-activity pipeline as apply/job flows. The shell wires this to its
   * AgentActivityTracker; events are real (from this pipeline), never
   * fabricated, and brief turns just have fewer nodes.
   */
  onActivity?: (event: {
    executionId: string;
    type: 'started' | 'analyzing' | 'tool_call' | 'tool_completed' | 'tool_failed' | 'completed' | 'failed';
    operation: string;
    detail?: string;
  }) => void;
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
 * Narration for an apply-intent turn after the run starter ran. States what
 * actually happened (started / queue empty / blocked) — never a promise the
 * pipeline doesn't back (the announce-then-drop bug).
 */
export function applyStartNarration(outcome: ApplyStartOutcome): string {
  if (!outcome.ok) {
    if (outcome.blocked && outcome.blocked.length > 0) {
      const missing = outcome.blocked.includes('profile')
        ? 'your profile (name + email)'
        : 'email access';
      return `I can't start applying yet — ${missing} is missing. Open Settings and fill it in, then ask me again.`;
    }
    return `I couldn't start the apply run${outcome.error ? `: ${outcome.error}` : ''}. Try again, or use "Start applying" in the Applications panel.`;
  }
  if (!outcome.started || (outcome.queued ?? 0) === 0) {
    return 'Your apply queue is empty — nothing to apply to right now. Search for jobs first, then ask me to apply.';
  }
  const n = outcome.queued ?? 0;
  return `Started applying — working through ${n} job${n === 1 ? '' : 's'} best-fit first. I'll pause at each one for your review before anything is submitted; the run progress shows every step.`;
}

/** Clarifying reply when apply intent fires with no runner wired. */
export function applyClarifyingReply(): string {
  return 'I found your queued jobs — start the run with the "Start applying" button in the Applications panel (it pauses for your review before any submission), or tell me which ones to skip first.';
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

  // Fix 1: one execution per chat turn; phases emitted as tool_call/tool_completed
  // pairs so the tracker collapses each into a single row with duration.
  const executionId = `chat-${conversationId}-${Date.now()}`;
  const activity = handlers.onActivity;
  const emitPhase = (type: 'tool_call' | 'tool_completed' | 'tool_failed', operation: string, detail?: string): void => {
    if (!activity) return;
    try {
      activity({ executionId, type, operation, ...(detail === undefined ? {} : { detail }) });
    } catch {
      // activity must never break the chat pipeline
    }
  };
  emitPhase('tool_call', 'understandMessage');
  emitPhase('tool_completed', 'understandMessage');
  emitPhase('tool_call', 'thinking');
  emitPhase('tool_completed', 'thinking');

  // v2 QA defect 1: route job-intent messages to the pipeline and return —
  // the LLM must NOT also reply (it would race the modal with a refusal).
  const isJobIntent = handlers.detectIntent
    ? handlers.detectIntent(userText)
    : detectJobIntent(userText) !== null;
  if (handlers.jobSearch && isJobIntent) {
    // Autonomy fix: an APPLY-intent message ("apply to the best-fit jobs in
    // my queue") starts the run — it never re-searched the feeds and went
    // silent. The detected intent decides the route.
    const intent: JobIntent = detectJobIntent(userText);
    if (intent === 'apply') {
      if (handlers.applyIntent) {
        const outcome = await handlers.applyIntent(userText);
        const narration = applyStartNarration(outcome);
        const assistant = store.appendMessage(conversationId, 'assistant', narration);
        return { assistant, user, jobSearch: null };
      }
      // No runner wired: ask/guide instead of a false "I'll work through
      // these" announcement with nothing behind it.
      const assistant = store.appendMessage(conversationId, 'assistant', applyClarifyingReply());
      return { assistant, user, jobSearch: null };
    }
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
  // Privacy guard (issue #98): raw model output is accumulated here; only
  // diffs of its scrubbed form are ever passed to onDelta, so no blocklisted
  // string can reach the chat pane. If scrubbing rewrites earlier output
  // (identity-leak deflection), emission stops — the renderer is append-only
  // and the fully-scrubbed text is what gets persisted below.
  let scrubbedText = '';
  emitPhase('tool_call', 'composingReply');
  try {
    await streamChat(llmMessages, (delta) => {
      assistantText += delta;
      const scrubbed = scrubPrivacyViolations(assistantText);
      if (scrubbed.startsWith(scrubbedText)) {
        const diff = scrubbed.slice(scrubbedText.length);
        if (diff.length > 0) handlers.onDelta(conversationId, diff);
        scrubbedText = scrubbed;
      }
      // not an extension → scrubbing rewrote something; emit nothing further
    });
  } catch (err) {
    emitPhase('tool_failed', 'composingReply');
    const message = err instanceof Error ? err.message : String(err);
    // v0.3.1 gateway model: gateway-unreachable / busy never surfaces as a
    // raw IPC error dump — it degrades gracefully into friendly narration
    // (same pattern as the "⚠️ Job feed unreachable" mock-feed warning).
    // "unreachable" is included because llm.ts brands network failures
    // "AI gateway unreachable — network request failed" (fix 6).
    if (/gateway|429|busy|unreachable/i.test(message)) {
      const busy = /429|busy/i.test(message);
      const narration = busy
        ? 'AI is busy right now (the gateway is rate-limiting requests) — try again in a moment.'
        : '⚠️ AI gateway unreachable — I can\'t reply right now. Your message is saved; please try again shortly.';
      const partial = assistantText.length > 0 ? scrubPrivacyViolations(assistantText) : narration;
      const assistant = store.appendMessage(conversationId, 'assistant', partial);
      return { assistant, user, jobSearch: null };
    }
    // Mid-stream failure: whatever was already streamed to the user must be
    // persisted, otherwise a reload shows the question with no reply at all.
    if (assistantText.length > 0) {
      store.appendMessage(conversationId, 'assistant', scrubPrivacyViolations(assistantText));
    }
    throw err;
  }

  emitPhase('tool_completed', 'composingReply');
  // Bug fix (activity completes, no reply appears): the reasoning model behind
  // the gateway sometimes streams ONLY reasoning tokens — zero content deltas —
  // so streamChat resolves with ''. Persisting that renders a silent turn: the
  // user sees the activity tree finish but no reply ever. Degrade to a friendly
  // fallback narration instead of an empty message (same graceful-gateway
  // pattern as the unreachable/429 narration above).
  if (assistantText.trim() === '') {
    const fallback =
      "⚠️ The AI returned an empty reply this time (the model spent its whole turn reasoning without producing an answer). Please try again — it usually succeeds on retry.";
    const assistant = store.appendMessage(conversationId, 'assistant', fallback);
    return { assistant, user, jobSearch: null };
  }
  const assistant = store.appendMessage(
    conversationId,
    'assistant',
    scrubPrivacyViolations(assistantText)
  );
  return { assistant, user, jobSearch: null };
}
