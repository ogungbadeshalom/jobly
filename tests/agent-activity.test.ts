import { describe, it, expect } from 'vitest';
import {
  AgentActivityTracker,
  humanizeOperation,
  sanitizeDetail,
  type ActivityEvent
} from '../src/main/agent-activity';

/** Factory for a minimal valid event. */
const ev = (over: Partial<ActivityEvent>): ActivityEvent => ({
  executionId: 'job-1',
  type: 'tool_call',
  timestamp: 1_000,
  operation: 'extractFormFields',
  humanReadable: 'Reading the application form',
  status: 'running',
  ...over
});

describe('humanizeOperation', () => {
  it('maps known internal names to human-readable activity', () => {
    expect(humanizeOperation('extractFormFields')).toBe('Reading the application form');
    expect(humanizeOperation('mapForm')).toBe('Planning your answers');
    expect(humanizeOperation('launchOverCdp')).toBe('Starting your browser');
    expect(humanizeOperation('navigate')).toBe('Opening the application page');
    expect(humanizeOperation('fillFields')).toBe('Filling in your details');
    expect(humanizeOperation('attachResume')).toBe('Attaching your resume');
    expect(humanizeOperation('submitApplication')).toBe('Submitting the application');
    expect(humanizeOperation('searchJobFeeds')).toBe('Searching job feeds');
    expect(humanizeOperation('scoreJobs')).toBe('Matching jobs to your resume');
  });

  it('falls back to a de-camelCased readable phrase for unknown ops', () => {
    expect(humanizeOperation('someNewStep')).toBe('Some new step');
  });
});

describe('sanitizeDetail', () => {
  it('removes windows file paths', () => {
    expect(sanitizeDetail('resume at C:\\Users\\me\\resume.pdf uploaded')).toBe(
      'resume at [file] uploaded'
    );
  });

  it('removes email addresses', () => {
    expect(sanitizeDetail('contact me@example.com for updates')).toBe('contact [email] for updates');
  });

  it('removes bearer tokens and api keys', () => {
    expect(sanitizeDetail('Authorization: Bearer abc.def.ghi')).toBe('Authorization: [redacted]');
    expect(sanitizeDetail('sk-abc123def456 failed')).toBe('[redacted] failed');
  });

  it('passes through plain human text', () => {
    expect(sanitizeDetail('navigation timed out after 60s')).toBe('navigation timed out after 60s');
  });

  it('truncates very long strings', () => {
    expect(sanitizeDetail('a'.repeat(500))).toHaveLength(143); // 140 + '…'
  });
});

describe('AgentActivityTracker', () => {
  it('emits events and keeps them in the snapshot', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ type: 'started', operation: 'processJob', humanReadable: 'Applying to Acme', status: 'running' }));
    const snap = t.snapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0].executionId).toBe('job-1');
    expect(snap[0].type).toBe('started');
  });

  it('dedupes exact duplicates by executionId+type+operation+timestamp', () => {
    const t = new AgentActivityTracker();
    const e = ev({});
    expect(t.emit(e)).not.toBeNull();
    expect(t.emit(e)).toBeNull();
    expect(t.emit({ ...e })).toBeNull();
    expect(t.snapshot()).toHaveLength(1);
  });

  it('replaces a running tool_call with the completion of the same operation', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ type: 'tool_call', operation: 'extractFormFields', status: 'running', timestamp: 1 }));
    t.emit(ev({ type: 'tool_completed', operation: 'extractFormFields', status: 'completed', timestamp: 2 }));
    const snap = t.snapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0].type).toBe('tool_completed');
    expect(snap[0].status).toBe('completed');
  });

  it('tracks per-operation durations', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ type: 'tool_call', operation: 'fillFields', timestamp: 1 }));
    t.emit(ev({ type: 'tool_completed', operation: 'fillFields', timestamp: 3_500 }));
    expect(t.snapshot()[0].durationMs).toBe(3_499);
  });

  it('keeps concurrent executions independent by executionId', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ executionId: 'job-1', operation: 'fillFields', timestamp: 1 }));
    t.emit(ev({ executionId: 'job-2', operation: 'fillFields', timestamp: 2 }));
    t.emit(ev({ executionId: 'job-2', type: 'tool_completed', operation: 'fillFields', timestamp: 3 }));
    // job-1's fillFields stays running; job-2's is completed
    const j1 = t.snapshot().filter((e) => e.executionId === 'job-1');
    const j2 = t.snapshot().filter((e) => e.executionId === 'job-2');
    expect(j1).toHaveLength(1);
    expect(j1[0].status).toBe('running');
    expect(j2).toHaveLength(1);
    expect(j2[0].status).toBe('completed');
  });

  it('supports nested executions via parentExecutionId', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ executionId: 'job-1', type: 'started', operation: 'processJob', status: 'running' }));
    t.emit(
      ev({
        executionId: 'sub-browser-1',
        type: 'sub_started',
        operation: 'launchOverCdp',
        status: 'running',
        parentExecutionId: 'job-1'
      })
    );
    t.emit(
      ev({
        executionId: 'sub-browser-1',
        type: 'sub_completed',
        operation: 'launchOverCdp',
        status: 'completed',
        parentExecutionId: 'job-1'
      })
    );
    const snap = t.snapshot();
    expect(snap).toHaveLength(2); // start + collapsed sub
    expect(snap[0].type).toBe('started');
    expect(snap[1].parentExecutionId).toBe('job-1');
  });

  it('marks a failed operation as failed and records safe error info', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ type: 'tool_call', operation: 'navigate', timestamp: 1 }));
    t.emit(
      ev({
        type: 'tool_failed',
        operation: 'navigate',
        status: 'failed',
        timestamp: 2,
        detail: 'C:\\secret\\path.exe did not open'
      })
    );
    const snap = t.snapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0].status).toBe('failed');
    // sanitized: no filesystem path survives into the payload
    expect(snap[0].detail).not.toMatch(/C:\\/);
  });

  it('never surfaces api keys through any event payload', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ detail: 'key: Bearer sk-abc123', humanReadable: 'start' }));
    const snap = t.snapshot();
    expect(JSON.stringify(snap)).not.toContain('sk-abc123');
  });

  it('trims history to a bounded number of events per execution', () => {
    const t = new AgentActivityTracker();
    for (let i = 0; i < 300; i++) {
      t.emit(ev({ operation: `op_${i}`, humanReadable: `step ${i}`, timestamp: i + 1, type: 'tool_completed', status: 'completed' }));
    }
    // bounded, not 300
    expect(t.snapshot().length).toBeLessThanOrEqual(120);
    // keeps the LATEST events
    const last = t.snapshot()[t.snapshot().length - 1];
    expect(last.humanReadable).toBe('step 299');
  });

  it('returns a snapshot filtered to active + recent executions for reconnect', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ executionId: 'done-1', type: 'started', operation: 'processJob', status: 'running', timestamp: 1 }));
    t.emit(ev({ executionId: 'done-1', type: 'completed', operation: 'processJob', status: 'completed', timestamp: 2 }));
    t.emit(ev({ executionId: 'live-1', type: 'started', operation: 'processJob', status: 'running', timestamp: 3 }));
    const snap = t.snapshot();
    expect(snap.some((e) => e.executionId === 'live-1')).toBe(true);
    expect(snap.some((e) => e.executionId === 'done-1')).toBe(true);
  });

  it('notifies subscribers through onEmit when an event passes dedupe', () => {
    const t = new AgentActivityTracker();
    const seen: ActivityEvent[] = [];
    t.onEmit = (e) => seen.push(e);
    t.emit(ev({ timestamp: 1 }));
    t.emit(ev({ timestamp: 1 })); // dup — no notify
    expect(seen).toHaveLength(1);
  });

  // Issue #367: the chat search pipeline emits `started` (not tool_call) for
  // "Searching job feeds". Completions of the same operation must collapse the
  // started row — an unpaired completion left the row running forever.
  describe('#367: started rows resolve when their operation finishes', () => {
    it('collapses started → tool_completed of the same operation into one completed row', () => {
      const t = new AgentActivityTracker();
      t.emit(ev({ type: 'started', operation: 'searchJobFeeds', humanReadable: 'Searching job feeds', status: 'running', timestamp: 1 }));
      t.emit(ev({ type: 'tool_completed', operation: 'searchJobFeeds', status: 'completed', timestamp: 5, detail: '12 matching roles' }));
      const snap = t.snapshot();
      expect(snap).toHaveLength(1);
      expect(snap[0].status).toBe('completed');
      expect(snap[0].type).toBe('tool_completed');
      expect(snap[0].durationMs).toBe(4);
    });

    it('collapses started → failed of the same operation into one failed row', () => {
      const t = new AgentActivityTracker();
      t.emit(ev({ type: 'started', operation: 'searchJobFeeds', humanReadable: 'Searching job feeds', status: 'running', timestamp: 1 }));
      t.emit(ev({ type: 'failed', operation: 'searchJobFeeds', status: 'failed', timestamp: 3, detail: 'job feed unreachable' }));
      const snap = t.snapshot();
      expect(snap).toHaveLength(1);
      expect(snap[0].status).toBe('failed');
      expect(snap[0].detail).toBe('job feed unreachable');
    });

    it('still collapses tool_call → tool_completed as before', () => {
      const t = new AgentActivityTracker();
      t.emit(ev({ type: 'tool_call', operation: 'scoreJobs', status: 'running', timestamp: 1 }));
      t.emit(ev({ type: 'tool_completed', operation: 'scoreJobs', status: 'completed', timestamp: 2 }));
      expect(t.snapshot()).toHaveLength(1);
      expect(t.snapshot()[0].status).toBe('completed');
    });
  });

  it('sanitizes humanReadable and operation strings too', () => {
    const t = new AgentActivityTracker();
    t.emit(ev({ humanReadable: 'call me@example.com', operation: 'fillFields' }));
    expect(t.snapshot()[0].humanReadable).not.toContain('me@example.com');
  });
});
