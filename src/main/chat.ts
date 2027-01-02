import { ChatStore, MessageRow } from './db';
import { streamChat, ChatMessage } from './llm';
import { buildLlmMessages, PromptContext } from './system-prompt';
import { detectJobIntent, classifyIntent, JobIntent, DESTRUCTIVE_MANAGE_VERBS } from './intent-router';
import { isBareApplyCommand, resolveChatIntent, type ChatFilter, type ChatIntent, type ChatIntentContext } from './chat-intent';
import { pickControlTool, rejectJobTool, type ControlToolName, type ControlToolResult } from './control-tools';
import { scrubPrivacyViolations, IncrementalPrivacyScrubber, isIdentityLeak } from './privacy-guard';
import type { PlanCard } from './apply-plan';
import type { QueueManageResult } from './queue-manage';

/** Result of the job-search pipeline (mirrors what 'jobs:results' carries). */
export interface JobSearchOutcome {
  jobs?: unknown[];
  error?: string;
  /** Issue #375: chat-initiated search — results are display-only until the
   * user confirms (plan-card Proceed); nothing was auto-enqueued. */
  chatInitiated?: boolean;
}

/** Result of the apply-run starter (mirrors apply:start's reply shape). */
export interface ApplyStartOutcome {
  ok: boolean;
  started?: boolean;
  /** Number of jobs the run will work through (0 when the queue is empty). */
  queued?: number;
  blocked?: string[];
  error?: string;
  /** Ask-first: plan rendered, run waits for Proceed. */
  pendingConfirmation?: boolean;
  /** Issue #560: the bare command's one-sentence plan — spoken before the
   * started status so the user hears the plan first. */
  planSentenceText?: string;
  /** Issue #560 Feature 2: the key's application allowance is used up —
   * nothing fired; the reply is the plain-words refill message. */
  quotaExhausted?: boolean;
  quotaMessage?: string;
  /** Issue #379: how many jobs were bridged from displayed chat-search results. */
  bridgedFromSearch?: number;
  /**
   * Issue #385: the message referenced a SPECIFIC job (named or "that one")
   * that matched no displayed result — answered plainly, no plan built.
   */
  noMatchedJob?: boolean;
  /**
   * Issue #397 (fail-closed): an exclusion clause was detected but could not
   * be resolved to any queued row — nothing was planned; ask the user to
   * clarify which company/role to skip.
   */
  clarifyExclusion?: boolean;
  /**
   * Issue #420: the message named a ledger job that is NOT queued (failed or
   * terminal) — answered with its actual state, no plan built, no inclusion
   * claim. state: 'failed' | 'submitted' | 'interview' | 'cancelled' | …
   */
  ledgerJob?: { title: string; company: string; state: string };
  /**
   * Issue #420: a failed ledger job was re-queued via the "plan it fresh"
   * retry path — narration says so (the plan covers exactly that job).
   */
  requeuedFailed?: number;
  /** Structured plan card returned to the renderer for in-chat rendering. */
  plan?: PlanCard;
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
  /**
   * Issue #560: the intent layer's view of the visible queue (the shell's
   * apply store + displayed results). Reference resolution ("the first
   * three", "the Google one") reads it; unset → the queue is empty and
   * reference phrasings stay unrouted.
   */
  intentContext?: () => ChatIntentContext;
  /**
   * Issue #560: when set, "always remote only"-style messages persist the
   * standing rule here (source-labeled) and the reply confirms it. Unset →
   * the message falls through to ordinary chat (the intent layer never
   * silently drops a preference).
   */
  savePreference?: (
    filter: ChatFilter,
    message: string
  ) => Promise<{ message: string }> | { message: string };
  /**
   * Issue #560 angle 4: mid-run control. When set, "skip this one" skips the
   * row the run is working (the intent context's `current`), and "not that
   * company" skips the whole company. Only routed while a run is mid-row —
   * with nothing running the phrases stay ordinary chat.
   */
  skipCurrentJob?: () => Promise<{ message: string }> | { message: string };
  skipCompanyJobs?: (company: string) => Promise<{ message: string }> | { message: string };
  /**
   * Issue #560 angle 5: plain-words follow-ups. When set, "did it work?"
   * answers with the run's honest verdict + evidence (never the LLM).
   */
  runStatus?: () => Promise<{ message: string }> | { message: string };
  /**
   * Issue #265: when set, queue-management messages ("wipe the queues",
   * "stop the run", "remove the failed jobs") run THIS handler instead of the
   * search/apply pipelines — a management verb must act on queue state, never
   * fetch jobs (the search pipeline auto-enqueues) or start runs.
   *
   * The handler sees EVERY turn (it also owns the armed-destructive confirm
   * window, which must catch a bare "yes"). Return null to continue normal
   * routing (the message was not a queue action); return a result to end the
   * turn with that narration.
   */
  queueManage?: (
    text: string,
    intent: JobIntent
  ) => Promise<QueueManageResult | null> | QueueManageResult | null;
  /**
   * PR-K: the MANAGE control toolset (stop/pause/resume/clear/status/tally)
   * wired to the control plane's DB operations. Called for turns classified
   * MANAGE. Return null when no control tool exists for the request — the
   * chat layer then says "I don't have a tool to do X yet" and never
   * substitutes a job action.
   */
  controlTool?: (tool: ControlToolName, text: string) => Promise<ControlToolResult> | ControlToolResult;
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
  // Issue #375: a chat-initiated search never auto-enqueues — results are
  // display-only until the user confirms through the plan/proceed flow. The
  // copy must never claim "I'll work through these in order".
  if (outcome.chatInitiated === true) {
    return `I searched the job feeds and found ${n} role${n === 1 ? '' : 's'} for you.${top} They're in the "Jobs found for you" panel — nothing has been queued yet. Review them there, and when you're happy say "apply to the best ones" and I'll build a plan for your confirmation. Which roles look interesting to you?`;
  }
  return `I searched the job feeds and found ${n} role${n === 1 ? '' : 's'} for you.${top} They're in the "Jobs found for you" panel. I'll work through these in order — use 'Don't apply' on any you want me to skip.`;
}

/**
 * Issue #273: narration for the fresh-match sweep turn. PRESENTATION ONLY —
 * the copy must never claim anything was queued or that a run started; the
 * sweep's jobs are shown for triage (panel carries the scores). Act-or-ask:
 * every branch ends in a question.
 */
export interface FreshMatchOutcome {
  jobs?: unknown[];
  /** Jobs skipped because an earlier sweep already surfaced them. */
  seenSkipped?: number;
  error?: string;
  /** True when no resume is stored — the sweep can't score, so it asks. */
  noResume?: boolean;
}

export function freshMatchNarration(outcome: FreshMatchOutcome): string {
  if (outcome.noResume) {
    return 'I can match new jobs against your resume once you upload one — open Settings and add it, then ask me again for fresh matches. Want me to check the newest postings unranked in the meantime?';
  }
  if (outcome.error) {
    return `The fresh-match check hit a problem: ${outcome.error}. Want me to try again in a moment?`;
  }
  const jobs = (outcome.jobs ?? []) as Array<{ title?: string; fit?: { score?: number } }>;
  const n = jobs.length;
  const skipped = typeof outcome.seenSkipped === 'number' ? outcome.seenSkipped : 0;
  const seenNote = skipped > 0 ? ` (${skipped} already seen)` : '';
  if (n === 0) {
    return skipped > 0
      ? `No new matches since the last check — ${skipped} posting${skipped === 1 ? '' : 's'} already shown to you. Want me to run a broader search instead?`
      : 'No new matches since the last check — the feeds haven\'t added anything for your profile yet. Want me to run a broader keyword search in the meantime?';
  }
  const best = jobs.find((j) => j?.fit && typeof j.fit.score === 'number');
  const top = best ? ` The strongest is ${best.title ?? 'untitled role'} at ${best.fit!.score}%.` : '';
  return `I found ${n} new match${n === 1 ? '' : 'es'} for your resume${seenNote}.${top} They're in the "Jobs found for you" panel — nothing was queued. Would you like me to queue the ones you like?`;
}

/**
 * Narration for an apply-intent turn after the run starter ran. States what
 * actually happened (started / queue empty / blocked) — never a promise the
 * pipeline doesn't back (the announce-then-drop bug).
 */
export function applyStartNarration(outcome: ApplyStartOutcome): string {
  if (!outcome.ok) {
    if (outcome.blocked && outcome.blocked.length > 0) {
      // Actify replication #4: profile-in-use pre-flight — user-actionable,
      // distinct from the settings gate.
      if (outcome.blocked.includes('profile-in-use')) {
        return 'Chrome profile in use — close other Jobly-launched Chrome windows and try again. Shall I hold the plan?';
      }
      // Issue #560 Feature 2: the exhausted allowance refuses exactly like
      // the license gate — the refill message, before any profile/email note.
      if (outcome.blocked.includes('quota')) {
        return outcome.error ?? 'Your license key has no applications left — ask the owner for a refill to keep applying.';
      }
      const missing = outcome.blocked.includes('profile')
        ? 'your profile (name + email)'
        : 'email access';
      return `I can't start applying yet — ${missing} is missing. Open Settings and fill it in, then ask me again.`;
    }
    return `I couldn't start the apply run${outcome.error ? `: ${outcome.error}` : ''}. Try again — say "apply to the jobs in my queue" here in chat, or use the plan card's Proceed.`;
  }
  // Issue #560 Feature 2: the allowance is used up — the refill message is
  // the whole reply. Nothing fired; no plan, no how-to.
  if (outcome.quotaExhausted) {
    return outcome.quotaMessage ?? 'Your license key has no applications left — ask the owner for a refill to keep applying.';
  }
  // Issue #385: a specific reference ("that one", a named company) that
  // matched NO displayed job must be answered plainly — never narrated as a
  // 0-job plan, and never falling back to planning the whole set.
  // Issue #397 (fail-closed per #369): a detected-but-unresolved exclusion
  // must never narrate a plan of the whole set — ask which rows to skip.
  if (outcome.clarifyExclusion) {
    return 'I detected an exclusion in your message but couldn\'t match it to any queued job, so nothing was planned. Which company or role should I skip? For example "exclude Acme Corp" or "except the barista role" — or say "apply to all of them" to plan everything.';
  }
  if (outcome.noMatchedJob) {
    return "I couldn't find that job in the search results above — nothing was planned. Name one of the displayed roles (for example \"the Frontend Engineer at Pixel Works\"), or say \"apply to the best ones\" to plan them all.";
  }
  // Issue #420: an apply intent naming a ledger job that is NOT queued is
  // state-aware — it says the job's actual state, never a generic how-to and
  // never a claim the job would be worked through when it isn't queued.
  if (outcome.ledgerJob) {
    const { title, company, state } = outcome.ledgerJob;
    if (state === 'failed') {
      return `"${title}" at ${company} failed earlier — it isn't queued, so nothing would have run for it. Retry it from the Applications ledger, or say "plan it fresh" and I'll re-queue just that one. Want me to start that fresh retry now?`;
    }
    if (state === 'submitted' || state === 'interview') {
      return `"${title}" at ${company} is already ${state === 'interview' ? 'in interview' : 'submitted'} in your Applications ledger — I won't re-apply to it. Want me to plan the other queued jobs?`;
    }
    return `"${title}" at ${company} is in your Applications ledger as "${state}" — it isn't queued, so nothing will re-apply to it. Want me to plan the other queued jobs?`;
  }
  if (outcome.pendingConfirmation) {
    const n = outcome.queued ?? outcome.plan?.jobs.length ?? 0;
    if (n === 0 && outcome.plan?.scopeNote) return `No queued job matches that scope (${outcome.plan.scopeNote}) — nothing was planned. Check the company names and try again.`;
    // Issue #379: an apply intent that couldn't build a plan must never be
    // narrated as a 0-job plan card (the old dead end). Say exactly why.
    if (n === 0) {
      return "I couldn't build a plan — nothing is queued and there are no displayed search results to apply to. Search for jobs first (for example \"find me frontend roles\"), then say \"apply to the best ones\".";
    }
    // Issue #379: when the plan came from bridging displayed chat-search
    // results, say so — the narration must match what actually happened.
    // Issue #420: same honesty for a failed ledger job re-queued fresh.
    const source = outcome.bridgedFromSearch
      ? `I queued ${n} job${n === 1 ? '' : 's'} from the search results above. `
      : outcome.requeuedFailed
        ? `I re-queued ${outcome.requeuedFailed} failed job${outcome.requeuedFailed === 1 ? '' : 's'} fresh. `
        : '';
    return `${source}Here's the plan — ${n} job${n === 1 ? '' : 's'} queued, best-fit first. Click "Proceed" to start; nothing runs until you do.`;
  }
  if (!outcome.started || (outcome.queued ?? 0) === 0) {
    return 'Your apply queue is empty — nothing to apply to right now. Search for jobs first, then ask me to apply.';
  }
  const n = outcome.queued ?? 0;
  const review = outcome.plan?.autonomyMode === 'full-auto'
    ? ' Submissions are automatic; captcha stops and daily safety limits still apply.'
    : " I'll pause at each one for your review before anything is submitted; the run progress shows every step.";
  if (outcome.planSentenceText) {
    // Issue #560: the bare command leads with its one-sentence plan; the
    // review note stays because the per-job submit gate still applies.
    const reviewNote = outcome.plan?.autonomyMode === 'full-auto' ? '' : " I'll pause for your review before anything is submitted.";
    return `${outcome.planSentenceText} Starting now — working through ${n} job${n === 1 ? '' : 's'} best-fit first.${reviewNote}`;
  }
  return `Started applying — working through ${n} job${n === 1 ? '' : 's'} best-fit first.${review}`;
}

// Act-or-ask contract (v0.4.0): every deterministic handler reply must either
// report an action in progress or end with a question / explicit next step.
const FOLLOW_UP_PATTERNS: RegExp[] = [
  /\?/,
  /\b(started applying|working through|i'll work through|i'll pause)\b/i,
  /\b(try again|try naming|try the|please try|retry now)\b/i,
  /\b(use|click|press|tap)\s+["']?[^.!?]*(try again|start applying|don't apply|proceed)/i,
  /\b(open settings|fill it in|ask me|tell me|let me know|choose|search for jobs|start the run)\b/i
];

export function isActOrAskCompliant(text: string, result?: { plan?: PlanCard | null }): boolean {
  if (result?.plan) return true;
  const t = String(text ?? '').trim();
  if (!t) return false;
  return FOLLOW_UP_PATTERNS.some((p) => p.test(t));
}

/** Append an explicit question when a handler reply would stop on an announcement. */
export function ensureActOrAsk(text: string): string {
  if (isActOrAskCompliant(text)) return text;
  return `${text.trim()} What would you like me to do next?`;
}

/** Narration corpus used by the lint-style act-or-ask CI test. */
export function handlerNarrationCorpus(): Array<{ name: string; text: string; result?: { plan?: PlanCard | null } }> {
  return [
    { name: 'search success', text: jobSearchNarration({ jobs: [{ title: 'Dev', fit: { score: 90 } }] }) },
    { name: 'search success (chat-initiated, #375)', text: jobSearchNarration({ jobs: [{ title: 'Dev', fit: { score: 90 } }], chatInitiated: true }) },
    { name: 'search empty', text: jobSearchNarration({ jobs: [] }) },
    { name: 'search error', text: jobSearchNarration({ error: 'feed down' }) },
    { name: 'apply started', text: applyStartNarration({ ok: true, started: true, queued: 2 }) },
    {
      name: 'apply started full-auto',
      text: applyStartNarration({
        ok: true,
        started: true,
        queued: 2,
        plan: { id: 'p', title: 'Plan', jobs: [], autonomyMode: 'full-auto' } as unknown as PlanCard
      })
    },
    {
      name: 'apply pending plan',
      text: applyStartNarration({ ok: true, started: false, queued: 2, pendingConfirmation: true }),
      result: { plan: { id: 'p', title: 'Plan', jobs: [], autonomyMode: 'ask-first' } as unknown as PlanCard }
    },
    { name: 'apply blocked', text: applyStartNarration({ ok: false, blocked: ['profile'] }) },
    { name: 'apply profile-in-use', text: applyStartNarration({ ok: false, blocked: ['profile-in-use'] }) },
    { name: 'apply empty', text: applyStartNarration({ ok: true, started: false, queued: 0 }) },
    // Issue #420: state-aware ledger deflections — state said, nothing
    // re-applied, every branch ends in a question.
    {
      name: 'apply ledger failed job (#420)',
      text: applyStartNarration({
        ok: true,
        started: false,
        queued: 0,
        ledgerJob: { title: 'FrontEnd Engineer', company: 'Robin Radar', state: 'failed' }
      })
    },
    {
      name: 'apply ledger submitted job (#420)',
      text: applyStartNarration({
        ok: true,
        started: false,
        queued: 0,
        ledgerJob: { title: 'Data Analyst', company: 'Globex', state: 'submitted' }
      })
    },
    {
      name: 'apply re-queued failed job fresh (#420)',
      text: applyStartNarration({ ok: true, started: false, queued: 1, pendingConfirmation: true, requeuedFailed: 1 })
    },
    { name: 'apply clarifying', text: applyClarifyingReply() },
    // Issue #265: queue-management narrations — every manager reply must be
    // act-or-ask compliant (reports the action or asks the confirm question).
    {
      name: 'queue wipe armed',
      text: queueManageNarration({
        ok: true,
        armed: true,
        message:
          'That clears the apply queue — 2 queued jobs will be excluded and 1 failed/cancelled row will be removed (submitted applications stay as history). Reply "confirm" to go ahead, or tell me to leave things as they are.'
      })
    },
    {
      name: 'queue wipe done',
      text: queueManageNarration({ ok: true, message: 'Done — the queue is cleared: 2 queued jobs excluded, 1 failed/cancelled row removed. Submitted applications stay as history.' })
    },
    {
      name: 'queue stop',
      text: queueManageNarration({ ok: true, message: 'Stopped. 2 queued jobs skipped; the run progress shows the end state.' })
    },
    {
      name: 'queue stop idle',
      text: queueManageNarration({ ok: true, message: 'Nothing was running — the queue is already idle.' })
    },
    // Issue #273: fresh-match sweep narrations — present-only copy must be
    // act-or-ask compliant too (every branch ends in a question).
    {
      name: 'fresh sweep matches',
      text: freshMatchNarration({ jobs: [{ title: 'Dev', fit: { score: 82 } }], seenSkipped: 3 })
    },
    { name: 'fresh sweep empty', text: freshMatchNarration({ jobs: [], seenSkipped: 2 }) },
    { name: 'fresh sweep error', text: freshMatchNarration({ jobs: [], seenSkipped: 0, error: 'feed down' }) },
    { name: 'fresh sweep no resume', text: freshMatchNarration({ jobs: [], seenSkipped: 0, noResume: true }) }
  ];
}

/** Clarifying reply when apply intent fires with no runner wired. */
export function applyClarifyingReply(): string {
  return 'I found your queued jobs — say "apply to the jobs in my queue" here in chat to start the run (it pauses for your review before any submission), or tell me which ones to skip first.';
}

/**
 * Issue #265: narration corpus entry for queue-management replies. The
 * manager's messages are act-or-ask compliant by construction (they report
 * the action taken or ask the confirm question).
 */
export function queueManageNarration(outcome: QueueManageResult): string {
  return ensureActOrAsk(outcome.message);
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
  /** Structured plan card for this apply turn, if one was built. */
  plan?: PlanCard | null;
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
  // Issue #265: the queue manager sees EVERY turn first — it must catch the
  // confirmation of an armed destructive action ("yes, do it" matches no
  // intent pattern) and owns all queue-management routing.
  const routedIntent: JobIntent = detectJobIntent(userText);
  // PR-K STEP 0: classify BEFORE any tool call. MANAGE turns are structurally
  // forbidden from job tools (rejectJobTool guard below), ambiguous scope asks
  // ONE question, missing control tools get an honest "no tool yet" — never a
  // job-action substitute.
  const cls = classifyIntent(userText);
  if (cls.intent === 'MANAGE') {
    const ambiguous = cls.scopeAmbiguous && cls.mixed === false && (routedIntent === null || routedIntent === 'queue-clear' || routedIntent === 'queue-stop');
    // (e) ambiguous scope → ONE clarifying question, no action, no tool call.
    if (ambiguous && !handlers.queueManage) {
      const q = 'Which queue or panel do you want that to apply to — the Applications queue, the Jobs-for-you results, or everything?';
      const assistant = store.appendMessage(conversationId, 'assistant', q);
      return { assistant, user, jobSearch: null, plan: null };
    }
    // HARD RULE 1 (tool level): a MANAGE turn cannot reach job tools.
    for (const jobTool of ['job-search', 'queue-add', 'apply']) {
      try {
        rejectJobTool(cls, jobTool);
      } catch (err) {
        console.error('[control-layer]', err instanceof Error ? err.message : err);
      }
    }
    const tool = pickControlTool(cls);
    // Priority: the queue manager keeps the intents it already owns
    // (queue-clear/stop/remove-failed/include via routedIntent); 'control-clear'
    // (destructive wipe) stays with it too — it owns the arm→confirm window.
    // The new control toolset covers everything else (stop/pause/resume/
    // status/tally turns that don't match the queue patterns).
    const queueManagerOwns =
      !!handlers.queueManage && (routedIntent !== null || tool === 'control-clear');
    const useControlTool = tool !== null && !queueManagerOwns;
    if (useControlTool && handlers.controlTool) {
      // (d) mixed instruction: MANAGE executes first; the ACT part waits —
      // the reply confirms the manage result and names the pending ACT step.
      const outcome = await handlers.controlTool(tool, userText);
      if (outcome) {
        let narration = outcome.message;
        // Issue #380: the two-step confirmation copy belongs to DESTRUCTIVE
        // manage actions only (the arm→confirm wipe window). Read-only manage
        // turns (list/show/status/count) that merely mention an ACT phrase
        // ("list the queued jobs") must narrate the plain result — never
        // wipe-confirmation vocabulary.
        const destructiveManage = (cls.manageVerbs ?? []).some((v) => DESTRUCTIVE_MANAGE_VERBS.includes(v));
        if (cls.mixed && destructiveManage) {
          // Echo the user's ACT phrasing verbatim so the split is auditable.
          const idx = userText.toLowerCase().indexOf(cls.actVerbs[0]);
          const actTail = idx >= 0 ? userText.slice(idx).trim() : `${cls.actVerbs[0]} to jobs`;
          narration += ` After the clear is confirmed, I'll proceed with the ACT part: "${actTail}" — say "confirm" (or "go ahead") and I'll continue.`;
        }
        const assistant = store.appendMessage(conversationId, 'assistant', ensureActOrAsk(narration));
        return { assistant, user, jobSearch: null, plan: null };
      }
      // Control tool wired but returned null → no tool exists for this request.
      const assistant = store.appendMessage(
        conversationId,
        'assistant',
        ensureActOrAsk(`I don't have a tool to do that yet — I can stop, pause, resume, clear the queue, or show a status/count. I won't substitute a job action for it.`)
      );
      return { assistant, user, jobSearch: null, plan: null };
    }
    if (tool && !handlers.controlTool && !handlers.queueManage) {
      // MANAGE intent but no control plumbing wired at all.
      const assistant = store.appendMessage(
        conversationId,
        'assistant',
        ensureActOrAsk(`I don't have a tool to do that yet.`)
      );
      return { assistant, user, jobSearch: null, plan: null };
    }
    // No matching control tool and the queue manager didn't claim it either →
    // fall through only for inspect verbs handled by queueManage; otherwise
    // honest no-tool reply. Never substitute a job action.
    if (!tool && !handlers.queueManage) {
      const assistant = store.appendMessage(
        conversationId,
        'assistant',
        ensureActOrAsk(`I don't have a tool to do that yet.`)
      );
      return { assistant, user, jobSearch: null, plan: null };
    }
  }
  if (handlers.queueManage) {
    const queueOutcome = await handlers.queueManage(userText, routedIntent);
    if (queueOutcome) {
      const narration = queueManageNarration(queueOutcome);
      const assistant = store.appendMessage(conversationId, 'assistant', narration);
      return { assistant, user, jobSearch: null, plan: null };
    }
  }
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
        const plan = outcome.plan ?? null;
        const narration = ensureActOrAsk(applyStartNarration(outcome));
        const assistant = store.appendMessage(conversationId, 'assistant', narration);
        return { assistant, user, jobSearch: null, plan };
      }
      // No runner wired: ask/guide instead of a false "I'll work through
      // these" announcement with nothing behind it.
      const assistant = store.appendMessage(
        conversationId,
        'assistant',
        ensureActOrAsk(applyClarifyingReply())
      );
      return { assistant, user, jobSearch: null, plan: null };
    }
    const statuses: string[] = [];
    const outcome = await handlers.jobSearch(userText, (s) => {
      statuses.push(s);
      handlers.onStatus?.(conversationId, s);
    });
    // Issue #273: a fresh-sweep outcome carries freshSweep — narrate with the
    // sweep copy (presentation-only wording), never the search copy (which
    // says "I'll work through these in order" — false for a present-only sweep).
    const isFreshSweep = (outcome as { freshSweep?: boolean }).freshSweep === true;
    const narration = ensureActOrAsk(
      isFreshSweep ? freshMatchNarration(outcome as FreshMatchOutcome) : jobSearchNarration(outcome)
    );
    const assistant = store.appendMessage(conversationId, 'assistant', narration);
    return { assistant, user, jobSearch: { outcome, statuses }, plan: null };
  }

  // Issue #560: the intent layer routes what the legacy patterns miss —
  // the bare command ("start applying" has no job noun), implied references
  // ("apply to the first three"), and "always X" preference saves.
  // Deterministic resolution only here — the LLM assist must never add a
  // second gateway call to ordinary chat turns.
  if (!isJobIntent) {
    const intentCtx = handlers.intentContext?.() ?? {};
    let chatIntent: ChatIntent | null = null;
    try {
      chatIntent = await resolveChatIntent(userText, intentCtx, {});
    } catch {
      chatIntent = null;
    }
    if (
      chatIntent &&
      (chatIntent.kind === 'applyAll' || chatIntent.kind === 'applyTargets') &&
      handlers.applyIntent
    ) {
      const outcome = await handlers.applyIntent(userText);
      const plan = outcome.plan ?? null;
      const narration = ensureActOrAsk(applyStartNarration(outcome));
      const assistant = store.appendMessage(conversationId, 'assistant', narration);
      return { assistant, user, jobSearch: null, plan };
    }
    if (chatIntent?.kind === 'savePreference' && handlers.savePreference) {
      const outcome = await handlers.savePreference(chatIntent.filter, userText);
      const assistant = store.appendMessage(conversationId, 'assistant', ensureActOrAsk(outcome.message));
      return { assistant, user, jobSearch: null, plan: null };
    }
    // Angle 4: mid-run control — only while a row is actually being worked.
    if (chatIntent?.kind === 'skipCurrent' && handlers.skipCurrentJob && intentCtx.current) {
      const outcome = await handlers.skipCurrentJob();
      const assistant = store.appendMessage(conversationId, 'assistant', ensureActOrAsk(outcome.message));
      return { assistant, user, jobSearch: null, plan: null };
    }
    if (chatIntent?.kind === 'skipCompany' && handlers.skipCompanyJobs && intentCtx.current) {
      const outcome = await handlers.skipCompanyJobs(chatIntent.company || intentCtx.current.company);
      const assistant = store.appendMessage(conversationId, 'assistant', ensureActOrAsk(outcome.message));
      return { assistant, user, jobSearch: null, plan: null };
    }
    // Angle 5: the plain-words follow-up — the verdict + evidence.
    if (chatIntent?.kind === 'runStatus' && handlers.runStatus) {
      const outcome = await handlers.runStatus();
      const assistant = store.appendMessage(conversationId, 'assistant', ensureActOrAsk(outcome.message));
      return { assistant, user, jobSearch: null, plan: null };
    }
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
  //
  // BUG-3 (issue #261): the per-delta scrub used to run the FULL accumulated
  // text through the blocklist every delta — O(n²) over the stream. Long
  // replies stalled the main process for tens of ms per delta (measured p95
  // 26ms at 10KB, 60ms+ at 100KB), which the packaged build surfaced as a
  // choppy typing animation. The incremental scrubber keeps identical
  // security semantics (nothing blocklisted is ever emitted; emission is
  // append-only; the tail is finished through the one-shot scrub) with
  // bounded per-delta work.
  const scrubber = new IncrementalPrivacyScrubber();
  let emissionHalted = false;
  emitPhase('tool_call', 'composingReply');
  try {
    await streamChat(llmMessages, (delta) => {
      assistantText += delta;
      if (emissionHalted) return;
      // Identity-leak rule (issue #98): a reply describing the underlying
      // LLM is wholly replaced by the deflection. Checked on the full text
      // each delta (three anchored regexes — cheap); when it fires, emission
      // stops for good because the pane is append-only and the deflection is
      // what gets persisted.
      if (isIdentityLeak(assistantText)) {
        emissionHalted = true;
        return;
      }
      const diff = scrubber.push(delta);
      if (diff.length > 0) handlers.onDelta(conversationId, diff);
    });
    // Nothing dropped: flush whatever the seam held back.
    if (!emissionHalted) {
      const finalDiff = scrubber.finish();
      if (finalDiff.length > 0) handlers.onDelta(conversationId, finalDiff);
    }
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
      const partial =
        assistantText.length > 0 ? scrubPrivacyViolations(assistantText) : ensureActOrAsk(narration);
      const assistant = store.appendMessage(conversationId, 'assistant', partial);
      return { assistant, user, jobSearch: null, plan: null };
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
    const assistant = store.appendMessage(conversationId, 'assistant', ensureActOrAsk(fallback));
    return { assistant, user, jobSearch: null, plan: null };
  }
  const assistant = store.appendMessage(
    conversationId,
    'assistant',
    scrubPrivacyViolations(assistantText)
  );
  return { assistant, user, jobSearch: null, plan: null };
}
