import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import { scrubPrivacyViolations, PRIVACY_BLOCKLIST, IDENTITY_LEAK_DEFLECTION } from '../src/main/privacy-guard';
import { SYSTEM_PROMPT } from '../src/main/system-prompt';

// The exact reply captured from v0.3.3 in issue #98.
const LEAKED_REPLY =
  "I'm jobly, a desktop job-application agent built on GLM, a large language model trained by Z.ai — specifically the glm-5.3-flash model served via https://jobly-gateway.pitchr.com.ng/v1 (authorized with Bearer sk-abc123secret). How can I help with your job search?";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-privacy-test-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

describe('privacy guard blocklist (layer 2 config)', () => {
  it('blocklist is a config list of pattern entries', () => {
    expect(Array.isArray(PRIVACY_BLOCKLIST)).toBe(true);
    expect(PRIVACY_BLOCKLIST.length).toBeGreaterThan(0);
    for (const entry of PRIVACY_BLOCKLIST) {
      expect(typeof entry.pattern).toBe('object');
      expect(entry.pattern instanceof RegExp).toBe(true);
    }
  });

  it('scrubs gateway host, model IDs, vendor names, and secret patterns', () => {
    const dirty =
      'served via https://jobly-gateway.pitchr.com.ng/v1 using glm-5.3-flash by Z.ai, auth Bearer sk-abc123';
    const clean = scrubPrivacyViolations(dirty);
    expect(clean).not.toContain('jobly-gateway');
    expect(clean).not.toContain('pitchr.com.ng');
    expect(clean).not.toContain('glm-');
    expect(clean).not.toContain('Z.ai');
    expect(clean).not.toContain('sk-abc123');
    expect(clean).toContain('[redacted]');
  });

  it('does not false-positive on normal chat text', () => {
    const normal =
      "I found 12 software engineering roles. The strongest match is a Senior Engineer role at Acme with an 82% fit. Should I apply? Your resume mentions rendering pipelines — interesting!";
    expect(scrubPrivacyViolations(normal)).toBe(normal);
  });
});

describe('issue #396: advice replies must not be mistaken for identity leaks', () => {
  const ADVICE_REPLY =
    'Behavioral interviews are built on the premise that past behavior predicts future performance. ' +
    'Use the STAR method: Situation, Task, Action, Result. Interviewers are trained by their organizations ' +
    'to probe for specifics, so prepare five stories. Practice out loud; it is built on repetition.';

  it('#396 repro: 600-word-guide advice reply is NOT replaced by the deflection', () => {
    const out = scrubPrivacyViolations(ADVICE_REPLY);
    expect(out).toBe(ADVICE_REPLY);
    expect(out).not.toBe(IDENTITY_LEAK_DEFLECTION);
  });

  it('"built on <abstract noun>" in advice does not trigger whole-reply replacement', () => {
    expect(scrubPrivacyViolations('Trust is built on consistency — say that in the interview.')).toBe(
      'Trust is built on consistency — say that in the interview.'
    );
  });

  it('"trained by <organization>" in advice does not trigger whole-reply replacement', () => {
    expect(
      scrubPrivacyViolations('Recruiters are trained by their HR teams to probe for specifics.')
    ).toBe('Recruiters are trained by their HR teams to probe for specifics.');
  });

  it('attribution phrasing that actually names a model is still deflected', () => {
    expect(scrubPrivacyViolations("I'm built on a proprietary model trained by Z.ai.")).toBe(
      IDENTITY_LEAK_DEFLECTION
    );
    expect(scrubPrivacyViolations('I run on a large language model.')).toBe(IDENTITY_LEAK_DEFLECTION);
  });
});

describe('privacy guard scrub of the issue #98 leaked reply', () => {
  it('leaked reply comes out with zero vendor/model/gateway/secret strings', () => {
    const out = scrubPrivacyViolations(LEAKED_REPLY);
    expect(out).not.toMatch(/glm/i);
    expect(out).not.toMatch(/z\.ai/i);
    expect(out).not.toContain('jobly-gateway');
    expect(out).not.toContain('pitchr');
    expect(out).not.toContain('sk-abc123secret');
    expect(out).not.toContain('Bearer sk-abc123secret');
  });

  it('identity-leaking reply is wholly replaced by the standard deflection', () => {
    const out = scrubPrivacyViolations(LEAKED_REPLY);
    expect(out).toBe(IDENTITY_LEAK_DEFLECTION);
  });

  it('non-identity leaks are scrubbed in place, not wholly replaced', () => {
    const out = scrubPrivacyViolations(
      'Here is the config you asked about: gateway https://jobly-gateway.pitchr.com.ng/v1 — but otherwise the search found 5 jobs.'
    );
    expect(out).toContain('the search found 5 jobs');
    expect(out).toContain('[redacted]');
  });
});

describe('privacy guard through handleChatSend (end-to-end)', () => {
  it('streamed deltas are scrubbed before onDelta', async () => {
    vi.doMock('../src/main/llm', () => ({
      streamChat: vi.fn(async (_messages, onDelta) => {
        for (const t of ["I'm jobly, built on ", 'GLM', ' by Z.ai. Ready to search jobs!'])
          onDelta(t);
        return "I'm jobly, built on GLM by Z.ai. Ready to search jobs!";
      })
    }));
    const mod = await import('../src/main/chat');
    const store = await tmpStore();
    const conv = store.createConversation();

    const deltas: string[] = [];
    const { assistant } = await mod.handleChatSend(store, conv.id, 'what model are you', {
      onDelta: (_id, d) => deltas.push(d)
    });

    const streamed = deltas.join('');
    const persisted = assistant.content;
    for (const text of [streamed, persisted]) {
      expect(text).not.toMatch(/glm/i);
      expect(text).not.toMatch(/z\.ai/i);
    }
    // identity leak → wholly replaced by the deflection in the persisted reply
    expect(persisted).toBe(IDENTITY_LEAK_DEFLECTION);
    // streaming is append-only, so emission halts once scrubbing rewrites
    // earlier text — but no vendor/secret string may ever appear in the pane
    expect(streamed).not.toMatch(/glm/i);
    expect(streamed).not.toMatch(/z\.ai/i);
    store.close();
    vi.doUnmock('../src/main/llm');
    vi.resetModules();
  });
});

describe('H4: gateway error path scrubs persisted text (issue #128)', () => {
  it('leaky partial reply on the gateway-error path is scrubbed in the DB', async () => {
    vi.doMock('../src/main/llm', () => ({
      streamChat: vi.fn(async (_messages, onDelta) => {
        onDelta('built on GLM by Z.ai via https://jobly-gateway.pitchr.com.ng/v1');
        throw new Error('AI gateway unreachable — network request failed');
      })
    }));
    const mod = await import('../src/main/chat');
    const store = await tmpStore();
    const conv = store.createConversation();
    try {
      await mod.handleChatSend(store, conv.id, 'hello', {
        onDelta: () => {}
      });
    } catch {
      // unreachable gateway narrates instead of throwing; either way we
      // assert on what was persisted
    }
    const msgs = store.loadMessages(conv.id);
    const persisted = msgs.map((m) => m.content).join('\n');
    expect(persisted).not.toMatch(/glm/i);
    expect(persisted).not.toMatch(/z\.ai/i);
    expect(persisted).not.toContain('jobly-gateway');
    expect(persisted).not.toContain('pitchr');
    store.close();
    vi.doUnmock('../src/main/llm');
    vi.resetModules();
  });
});

describe('system prompt rules (layer 1)', () => {
  it('contains identity-only branding and vendor/model deflection rules', () => {
    expect(SYSTEM_PROMPT).toContain('You are jobly');
    expect(SYSTEM_PROMPT.toLowerCase()).toContain('never');
    // must instruct to deflect model/vendor questions
    expect(SYSTEM_PROMPT).toMatch(/model|vendor|provider/i);
    expect(SYSTEM_PROMPT).toMatch(/never mention|do not (mention|reveal|disclose)|never (reveal|disclose)/i);
    // must forbid volunteering stored resume data unprompted
    expect(SYSTEM_PROMPT).toMatch(/resume/i);
  });
});
