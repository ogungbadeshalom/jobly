import { describe, it, expect } from 'vitest';
import { buildLlmMessages } from '../src/main/system-prompt';

/**
 * Spec gap (settings v2 round): Career history roles saved in Settings
 * (prefs.careerRoles) were never fed to the agent — it could not answer
 * experience questions from them. The system prompt must include a compact
 * career-history context block when roles exist.
 */

describe('buildLlmMessages career-history context', () => {
  it('includes career roles in the system message when provided', () => {
    const roles = [
      { company: 'Acme', title: 'Senior Dev', dates: '2021 — present', highlights: 'Led payments' }
    ];
    const msgs = buildLlmMessages([], { careerRoles: roles });
    const sys = msgs[0].content;
    expect(msgs[0].role).toBe('system');
    expect(sys).toContain('Career history');
    expect(sys).toContain('Senior Dev at Acme');
    expect(sys).toContain('2021 — present');
    expect(sys).toContain('Led payments');
    // The base system prompt is still there.
    expect(sys).toContain('jobly');
  });

  it('adds nothing when there are no career roles', () => {
    const msgs = buildLlmMessages([], { careerRoles: [] });
    expect(msgs[0].content).not.toContain('Career history');
  });

  it('adds nothing when the option is absent (back-compat)', () => {
    const msgs = buildLlmMessages([{ role: 'user', content: 'hi' }]);
    expect(msgs[0].content).not.toContain('Career history');
    expect(msgs).toHaveLength(2);
  });

  it('skips malformed roles instead of crashing the chat path', () => {
    const msgs = buildLlmMessages([], {
      careerRoles: [{ company: 'X', title: 'T', dates: '', highlights: '' }]
    });
    expect(msgs[0].content).toContain('T at X');
  });
});
