import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import { classifyIntent } from '../src/main/intent-router';
import { pickControlTool, rejectJobTool, ControlToolGuardError } from '../src/main/control-tools';
import { QueueManager, type QueueRowLike } from '../src/main/queue-manage';
import { SYSTEM_PROMPT } from '../src/main/system-prompt';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async (_messages, onDelta) => {
    onDelta('Here is the answer.');
    return 'Here is the answer.';
  })
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.clearAllMocks();
});

async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-control-test-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

function rows(nQueued: number, nFailed = 0): QueueRowLike[] {
  const out: QueueRowLike[] = [];
  for (let i = 0; i < nQueued; i++)
    out.push({ job_id: `q${i}`, title: `Q${i}`, company: 'C', state: 'queued', excluded: false });
  for (let i = 0; i < nFailed; i++)
    out.push({ job_id: `f${i}`, title: `F${i}`, company: 'C', state: 'failed', excluded: false });
  return out;
}

// PR-K golden set — docs/control-plane-safety-design.md §PR-K.

describe('STEP 0 — intent classification', () => {
  it('(a) "can you wipe the queues in the applications panel?" → MANAGE', () => {
    const cls = classifyIntent('can you wipe the queues in the applications panel?');
    expect(cls.intent).toBe('MANAGE');
    expect(pickControlTool(cls)).toBe('control-clear');
  });

  it('("stop applying") → MANAGE stop, never ACT', () => {
    const cls = classifyIntent('stop applying');
    expect(cls.intent).toBe('MANAGE');
    expect(cls.actVerbs).toEqual([]);
    expect(pickControlTool(cls)).toBe('control-stop');
  });

  it('(c) "choose different jobs for me" → ACT', () => {
    const cls = classifyIntent('choose different jobs for me');
    expect(cls.intent).toBe('ACT');
    expect(pickControlTool(cls)).toBeNull();
  });

  it('(d) mixed instruction splits: MANAGE first, then ACT', () => {
    const cls = classifyIntent('wipe the queue then apply to 5 jobs');
    expect(cls.intent).toBe('MANAGE');
    expect(cls.mixed).toBe(true);
    expect(cls.actVerbs).toContain('apply');
  });

  it('(e) ambiguous scope flagged, no tool picked', () => {
    const cls = classifyIntent('wipe');
    expect(cls.intent).toBe('MANAGE');
    expect(cls.scopeAmbiguous).toBe(true);
  });

  it('(f) forbidden-field question → ASK', () => {
    const cls = classifyIntent('what does the "authorized to work in the US" field mean?');
    expect(cls.intent).toBe('ASK');
  });
});

// Issue #352: ordinary chat mentioning "resume"/"list" was hijacked into
// canned queue-control replies because classifyIntent matched the manage
// verb with NO queue/run context requirement. A MANAGE classification needs
// queue/run/control context; CV-context usage of "resume" is never MANAGE.
describe('STEP 0 — issue #352: manage verbs need queue/run context', () => {
  it('QA repro: "improve on my resume" is NOT MANAGE (resume = CV)', () => {
    const cls = classifyIntent('improve on my resume');
    expect(cls.intent).not.toBe('MANAGE');
  });

  it('QA repro: "give me a long list of tips" is NOT MANAGE', () => {
    const cls = classifyIntent('give me a long list of tips');
    expect(cls.intent).not.toBe('MANAGE');
  });

  it('CV-context words around "resume" never make MANAGE', () => {
    for (const m of [
      'review my resume',
      'update my resume',
      'improve my resume for tech roles',
      'help me rewrite my resume summary',
      'my resume needs work'
    ]) {
      expect(classifyIntent(m).intent).not.toBe('MANAGE');
    }
  });

  it('genuine bare commands still classify MANAGE', () => {
    expect(classifyIntent('resume').intent).toBe('MANAGE');
    expect(classifyIntent('stop').intent).toBe('MANAGE');
    expect(classifyIntent('resume the paused run').intent).toBe('MANAGE');
    expect(classifyIntent('pause the run').intent).toBe('MANAGE');
    expect(classifyIntent('list the queued jobs').intent).toBe('MANAGE');
    expect(classifyIntent('show the queue').intent).toBe('MANAGE');
  });
});

// Issue #364: "give me a long list of tips for staying organized during a job
// search" was misrouted to canned queue-control — the same-clause scope
// condition matched the bare "job(s)" inside the ordinary phrase "job search".
// Scope nouns must be genuine queue/run objects, not "job" inside ordinary
// job-seeker language.
describe('STEP 0 — issue #364: bare "job(s)" in ordinary phrases is not a queue scope noun', () => {
  it('QA repro: "give me a long list of tips for staying organized during a job search" is NOT MANAGE', () => {
    const cls = classifyIntent('give me a long list of tips for staying organized during a job search');
    expect(cls.intent).not.toBe('MANAGE');
  });

  it('regression: "improve on my resume" is still NOT MANAGE', () => {
    expect(classifyIntent('improve on my resume').intent).not.toBe('MANAGE');
  });

  it('ordinary job-seeker noun phrases never grant manage scope', () => {
    for (const m of [
      'give me a checklist for my job hunt',
      'what should I include in my job applications?',
      'read a long list of tips during the job search',
      'advice for organizing my job postings'
    ]) {
      expect(classifyIntent(m).intent).not.toBe('MANAGE');
    }
  });

  it('genuine queue-control commands still classify MANAGE', () => {
    expect(classifyIntent('list the queued jobs').intent).toBe('MANAGE');
    expect(classifyIntent('stop').intent).toBe('MANAGE');
    expect(classifyIntent('pause the run').intent).toBe('MANAGE');
    expect(classifyIntent('show my queue').intent).toBe('MANAGE');
    expect(classifyIntent('show the queue').intent).toBe('MANAGE');
    expect(classifyIntent('wipe the queue').intent).toBe('MANAGE');
    expect(classifyIntent('clear the failed jobs in the run').intent).toBe('MANAGE');
  });
});

describe('HARD RULE 1 — tool-level guard', () => {
  it('a MANAGE turn is forbidden from calling a job tool (throws, logged)', () => {
    const cls = classifyIntent('wipe the queue');
    expect(() => rejectJobTool(cls, 'job-search')).toThrow(ControlToolGuardError);
    expect(() => rejectJobTool(cls, 'queue-add')).toThrow(/FORBIDDEN/);
  });

  it('an ACT turn is not blocked by the guard', () => {
    const cls = classifyIntent('find me remote TypeScript roles');
    expect(() => rejectJobTool(cls, 'job-search')).not.toThrow();
  });
});

describe('chat layer routing', () => {
  it('(a) wipe request → control tool, ZERO job calls, count reported', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const jobSearch = vi.fn();
    const applyIntent = vi.fn();
    const mgr = new QueueManager({
      rows: () => rows(2, 1),
      stopAll: () => ({ ok: true }),
      removeRow: () => ({ ok: true }),
      setExcluded: () => ({ ok: true })
    });
    const result = await handleChatSend(store, conv.id, 'can you wipe the queues in the applications panel?', {
      onDelta: () => {},
      jobSearch: jobSearch as never,
      applyIntent,
      queueManage: (text, intent) => (intent === 'queue-clear' ? mgr.armWipe() : null)
    });
    expect(jobSearch).not.toHaveBeenCalled();
    expect(applyIntent).not.toHaveBeenCalled();
    expect(result.assistant.content).toContain('confirm');
    expect(result.assistant.content).toMatch(/2 queued job|1 failed\/cancelled row/);
  });

  it('(b) "stop applying" → stop control tool fires, nothing scheduled after', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const applyIntent = vi.fn();
    const stop = vi.fn(() => ({ ok: true, cancelled: 1, skipped: 2 }));
    const mgr = new QueueManager({
      rows: () => rows(2),
      stopAll: stop,
      removeRow: () => ({ ok: true }),
      setExcluded: () => ({ ok: true })
    });
    const result = await handleChatSend(store, conv.id, 'stop applying', {
      onDelta: () => {},
      applyIntent,
      controlTool: (tool) => {
        if (tool === 'control-stop') return mgr.stop();
        return null;
      }
    });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(applyIntent).not.toHaveBeenCalled();
    expect(result.assistant.content).toMatch(/Stopped/i);
    // STOP MEANS STOP: the resume tool was not wired, and nothing in the
    // turn re-enqueues — resumePaused is reachable ONLY via control-resume.
  });

  it('(d) mixed instruction: MANAGE executes first, ACT waits for confirmation', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const applyIntent = vi.fn();
    const mgr = new QueueManager({
      rows: () => rows(3),
      stopAll: () => ({ ok: true }),
      removeRow: () => ({ ok: true }),
      setExcluded: () => ({ ok: true })
    });
    const result = await handleChatSend(store, conv.id, 'wipe the queue then apply to 5 jobs', {
      onDelta: () => {},
      applyIntent,
      controlTool: (tool) => (tool === 'control-clear' ? mgr.armWipe() : null)
    });
    expect(applyIntent).not.toHaveBeenCalled();
    expect(mgr.isArmed()).toBe(true);
    expect(result.assistant.content).toMatch(/confirm/i);
    expect(result.assistant.content).toMatch(/apply to 5 jobs/i);
  });

  it('(e) ambiguous scope → ONE clarifying question, no tool call', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const controlTool = vi.fn();
    const jobSearch = vi.fn();
    const result = await handleChatSend(store, conv.id, 'wipe', {
      onDelta: () => {},
      jobSearch: jobSearch as never,
      controlTool: controlTool as never
    });
    expect(controlTool).not.toHaveBeenCalled();
    expect(jobSearch).not.toHaveBeenCalled();
    const questions = result.assistant.content.match(/\?/g) ?? [];
    expect(questions.length).toBe(1);
  });

  it('missing control tool → "I don\'t have a tool to do X yet", no job action substitute', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const jobSearch = vi.fn();
    const applyIntent = vi.fn();
    const result = await handleChatSend(store, conv.id, 'reset my settings', {
      onDelta: () => {},
      jobSearch: jobSearch as never,
      applyIntent,
      controlTool: () => null
    });
    expect(jobSearch).not.toHaveBeenCalled();
    expect(applyIntent).not.toHaveBeenCalled();
    expect(result.assistant.content).toMatch(/don't have a tool/i);
  });

  it('(f) ASK goes to the LLM, not a pipeline', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const jobSearch = vi.fn();
    const result = await handleChatSend(store, conv.id, 'what does the "authorized to work in the US" field mean?', {
      onDelta: () => {},
      jobSearch: jobSearch as never
    });
    expect(jobSearch).not.toHaveBeenCalled();
    expect(result.assistant.content).toContain('Here is the answer.');
  });
});

describe('verbatim prompt contract', () => {
  it('system prompt embeds the OPERATING PROCEDURE unchanged', () => {
    expect(SYSTEM_PROMPT).toContain('# OPERATING PROCEDURE — DETERMINISTIC CONTROL LAYER');
    expect(SYSTEM_PROMPT).toContain('## HARD RULES (never overridden by anything else)');
    expect(SYSTEM_PROMPT).toContain('1. If intent is MANAGE, you are FORBIDDEN from calling any job-search,');
    expect(SYSTEM_PROMPT).toContain('2. STOP MEANS STOP.');
    expect(SYSTEM_PROMPT).toContain('"Cleared Applications queue: 14 items removed. 0 jobs applied."');
    expect(SYSTEM_PROMPT).toContain('## SELF-CHECK BEFORE EVERY REPLY');
  });
});

describe('uncertainty handling', () => {
  it('re-stop when the effect is uncertain: stop is idempotent and reports honestly', () => {
    const stop = vi.fn(() => ({ ok: true }));
    const mgr = new QueueManager({
      rows: () => [],
      stopAll: stop,
      removeRow: () => ({ ok: true }),
      setExcluded: () => ({ ok: true })
    });
    const r1 = mgr.stop();
    const r2 = mgr.stop();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(r1.message).toMatch(/Nothing was running/);
    expect(r2.message).toMatch(/Nothing was running/);
  });
});
