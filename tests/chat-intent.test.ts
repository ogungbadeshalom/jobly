import { describe, expect, it } from 'vitest';
import {
  resolveChatIntent,
  planSentence,
  type ChatIntentContext,
  type ChatQueueJob,
} from '../src/main/chat-intent';

const queue: ChatQueueJob[] = [
  { jobId: 'j1', title: 'Senior Frontend Engineer', company: 'Stripe', fitScore: 91 },
  { jobId: 'j2', title: 'Platform Engineer', company: 'Google LLC', fitScore: 88 },
  { jobId: 'j3', title: 'Frontend Developer', company: 'Linear', fitScore: 84 },
  { jobId: 'j4', title: 'Web Engineer', company: 'Notion', fitScore: 80 },
  { jobId: 'j5', title: 'UI Engineer', company: 'Vercel', fitScore: 77 },
];

const ctx: ChatIntentContext = { queue, defaultBatch: 10, highlightedJobId: 'j3' };

describe('the bare command', () => {
  it.each([
    'apply to jobs for me',
    'apply for me',
    'can you apply to jobs for me?',
    'start applying',
    'Apply to jobs for me',
  ])('"%s" means: apply to everything that fits, default batch', async (message) => {
    const intent = await resolveChatIntent(message, ctx);
    expect(intent).toEqual({ kind: 'applyAll', batch: null, filters: [] });
  });

  it('a number in the message sets the batch', async () => {
    const intent = await resolveChatIntent('apply to 5 jobs for me', ctx);
    expect(intent).toEqual({ kind: 'applyAll', batch: 5, filters: [] });
  });

  it('a spelled number sets the batch', async () => {
    const intent = await resolveChatIntent('apply to three jobs for me', ctx);
    expect(intent).toEqual({ kind: 'applyAll', batch: 3, filters: [] });
  });
});

describe('implied references resolved against the visible queue', () => {
  it('"apply to that one" picks the highlighted job', async () => {
    const intent = await resolveChatIntent('apply to that one', ctx);
    expect(intent).toMatchObject({ kind: 'applyTargets' });
    expect((intent as any).targets).toEqual([queue[2]]);
  });

  it('"apply to the Google one" matches the company case-insensitively and partially', async () => {
    const intent = await resolveChatIntent('apply to the Google one', ctx);
    expect(intent).toMatchObject({ kind: 'applyTargets' });
    expect((intent as any).targets).toEqual([queue[1]]);
  });

  it('"apply to the first three" takes the first three in visible order', async () => {
    const intent = await resolveChatIntent('apply to the first three', ctx);
    expect(intent).toMatchObject({ kind: 'applyTargets' });
    expect((intent as any).targets).toEqual([queue[0], queue[1], queue[2]]);
  });

  it('two references in one message resolve both', async () => {
    const intent = await resolveChatIntent('apply to the Google one and the Stripe one', ctx);
    expect(intent).toMatchObject({ kind: 'applyTargets' });
    expect((intent as any).targets).toEqual([queue[0], queue[1]]);
  });
});

describe('vague constraints parsed as filters', () => {
  it('"remote only" is a filter', async () => {
    const intent = await resolveChatIntent('apply to jobs for me, remote only', ctx);
    expect(intent).toEqual({
      kind: 'applyAll',
      batch: null,
      filters: [{ kind: 'remoteOnly' }],
    });
  });

  it('"not Amazon" excludes the company', async () => {
    const intent = await resolveChatIntent('apply to jobs for me but not Amazon', ctx);
    expect(intent).toEqual({
      kind: 'applyAll',
      batch: null,
      filters: [{ kind: 'excludeCompany', company: 'Amazon' }],
    });
  });

  it('"over 80k" is a salary floor, including the $ and full-number forms', async () => {
    for (const message of [
      'apply to jobs for me, over 80k',
      'apply to jobs for me, over $80,000',
      'apply to jobs for me, 80k+',
    ]) {
      const intent = await resolveChatIntent(message, ctx);
      expect(intent).toEqual({
        kind: 'applyAll',
        batch: null,
        filters: [{ kind: 'minSalary', amount: 80000 }],
      });
    }
  });

  it('several constraints in one sentence all become filters', async () => {
    const intent = await resolveChatIntent(
      'apply to remote jobs for me, not Amazon, over 80k',
      ctx,
    );
    expect(intent).toEqual({
      kind: 'applyAll',
      batch: null,
      filters: [
        { kind: 'remoteOnly' },
        { kind: 'excludeCompany', company: 'Amazon' },
        { kind: 'minSalary', amount: 80000 },
      ],
    });
  });
});

describe('"always" persists a preference, not a one-off filter', () => {
  it('"always remote only" is a saved preference', async () => {
    const intent = await resolveChatIntent('always remote only', ctx);
    expect(intent).toEqual({ kind: 'savePreference', filter: { kind: 'remoteOnly' } });
  });

  it('"never apply to Amazon" saves an exclusion preference', async () => {
    const intent = await resolveChatIntent('never apply to Amazon', ctx);
    expect(intent).toEqual({
      kind: 'savePreference',
      filter: { kind: 'excludeCompany', company: 'Amazon' },
    });
  });

  it('"from now on remote only" saves the preference too', async () => {
    const intent = await resolveChatIntent('from now on, remote only', ctx);
    expect(intent).toEqual({ kind: 'savePreference', filter: { kind: 'remoteOnly' } });
  });
});

describe('mid-run natural-language control', () => {
  it('"stop" latches the run', async () => {
    expect(await resolveChatIntent('stop', ctx)).toEqual({ kind: 'stopRun' });
    expect(await resolveChatIntent('stop the run', ctx)).toEqual({ kind: 'stopRun' });
  });

  it('"skip this one" skips the current row', async () => {
    const withCurrent: ChatIntentContext = { ...ctx, current: queue[0] };
    expect(await resolveChatIntent('skip this one', withCurrent)).toEqual({
      kind: 'skipCurrent',
    });
  });

  it('"not that company" skips the whole company of the current row', async () => {
    const withCurrent: ChatIntentContext = { ...ctx, current: queue[1] };
    expect(await resolveChatIntent('not that company', withCurrent)).toEqual({
      kind: 'skipCompany',
      company: 'Google LLC',
    });
  });

  it('"stop applying to Amazon" is a preference, not a stop', async () => {
    expect(await resolveChatIntent('stop applying to Amazon', ctx)).toEqual({
      kind: 'savePreference',
      filter: { kind: 'excludeCompany', company: 'Amazon' },
    });
  });
});

describe('plain-words follow-ups', () => {
  it.each(['did it work?', 'how did it go?', 'did you finish?', 'any luck?'])(
    '"%s" asks for the run verdict',
    async (message) => {
      expect(await resolveChatIntent(message, ctx)).toEqual({ kind: 'runStatus' });
    },
  );
});

describe('ordinary conversation stays chat', () => {
  it('non-command messages fall through to chat (no LLM needed for the core phrasings)', async () => {
    expect(await resolveChatIntent('what does this app do?', ctx)).toEqual({ kind: 'chat' });
    expect(await resolveChatIntent('hey there', ctx)).toEqual({ kind: 'chat' });
  });
});

describe('LLM assist for phrasings the deterministic patterns miss', () => {
  it('uses the llmCall seam and accepts a well-formed applyAll answer', async () => {
    const llm = async () =>
      JSON.stringify({ kind: 'applyAll', batch: null, filters: [] });
    const intent = await resolveChatIntent('grab whatever fits and send it', ctx, { llm });
    expect(intent).toEqual({ kind: 'applyAll', batch: null, filters: [] });
  });

  it('an LLM that errors or answers garbage falls back to chat — never an invented action', async () => {
    const boom = async () => {
      throw new Error('gateway down');
    };
    expect(await resolveChatIntent('grab whatever fits and send it', ctx, { llm: boom })).toEqual({
      kind: 'chat',
    });
    const junk = async () => 'I would apply to some jobs for you!';
    expect(await resolveChatIntent('grab whatever fits and send it', ctx, { llm: junk })).toEqual({
      kind: 'chat',
    });
  });

  it('deterministic matches never spend an LLM call', async () => {
    let calls = 0;
    const llm = async () => {
      calls += 1;
      return '{"kind":"chat"}';
    };
    await resolveChatIntent('apply to jobs for me', ctx, { llm });
    expect(calls).toBe(0);
  });
});

describe('the one-sentence plan', () => {
  it('the bare command states the default batch and the stop-and-report promise', () => {
    const sentence = planSentence({ kind: 'applyAll', batch: null, filters: [] }, ctx);
    expect(sentence).toBe(
      "I'll apply to 10 jobs that fit your profile, then stop and report how it went.",
    );
  });

  it('an explicit batch is stated as given', () => {
    const sentence = planSentence({ kind: 'applyAll', batch: 3, filters: [] }, ctx);
    expect(sentence).toBe(
      "I'll apply to 3 jobs that fit your profile, then stop and report how it went.",
    );
  });

  it('filters are named in the plan', () => {
    const sentence = planSentence(
      {
        kind: 'applyAll',
        batch: null,
        filters: [
          { kind: 'remoteOnly' },
          { kind: 'excludeCompany', company: 'Amazon' },
          { kind: 'minSalary', amount: 80000 },
        ],
      },
      ctx,
    );
    expect(sentence).toBe(
      "I'll apply to 10 remote jobs, not Amazon, over $80k, that fit your profile, then stop and report how it went.",
    );
  });

  it('picked jobs are named by company in the plan', () => {
    const sentence = planSentence({ kind: 'applyTargets', targets: [queue[0], queue[2]], phrase: 'the first two' }, ctx);
    expect(sentence).toBe(
      "I'll apply to the 2 jobs you picked (Stripe, Linear), then stop and report how it went.",
    );
  });
});
