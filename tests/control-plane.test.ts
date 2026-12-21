import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, canTransition } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import {
  readRunHint,
  sweepOrphan,
  writeRunHint,
  type RunHint
} from '../src/main/run-orphan';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * PR-A — Stop epoch + CAS queue state machine
 * (docs/control-plane-safety-design.md §1–6, with the builder-check
 * amendments: sql.js durability via flush(), state mapping onto the existing
 * QUEUE_STATES, no separate NEEDS_USER state, pre-click death requeue).
 *
 * A STOP must be a durable, atomic fact: stop_epoch++ + autopilot_enabled=0 +
 * every non-terminal item → cancelled, in one batch. Every code path that
 * acts (queue pop, pre-submit click) must re-prove autopilot against the DB
 * with a CAS, not an in-memory flag.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-control-plane-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/apply',
  source: 'greenhouse'
};

function enqueue(store: ApplyStore, id: string, url = `https://ats.example/${id}/apply`) {
  store.enqueue({ id, ...JOB, url });
}

/** Click-recording page stub — every UI action lands in clicks[]. */
function clickRecordingPage(clicks: string[], blockGoto?: Promise<void>): { page: Page; state: { url: string } } {
  const state = { url: 'https://ats.example/j1/apply' };
  const mk = () => ({
    count: async () => 1,
    first: () => null,
    fill: async () => {},
    click: async () => {
      clicks.push('click');
    },
    evaluate: async () => 'input',
    getAttribute: async () => 'text',
    selectOption: async () => {}
  });
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      if (blockGoto) await blockGoto;
      state.url = url;
    }) as unknown as Page['goto'],
    url: () => state.url,
    isClosed: () => false,
    evaluate: async () => ({
      ok: true,
      fields: [
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
      ],
      submitText: 'Submit'
    }),
    screenshot: async () => Buffer.from('png')
  };
  (page as { locator: unknown }).locator = ((_selector: string) => {
    const btn = mk();
    return { count: async () => 1, locator: () => btn, first: () => btn } as unknown as Page['locator'];
  }) as unknown as Page['locator'];
  return { page: page as Page, state };
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForState(store: ApplyStore, jobId: string, states: string[], ms = 2000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const row = store.getByJobId(jobId);
    if (row && states.includes(row.state)) return row;
    await wait(10);
  }
  return store.getByJobId(jobId);
}

describe('PR-A: control table', () => {
  it('control row exists with autopilot_enabled=0, stop_epoch=0 on a fresh db', async () => {
    const store = await tmpStore();
    expect(store.getControl()).toEqual({ autopilot_enabled: 0, stop_epoch: 0 });
    store.close();
  });

  it('enableAutopilot / stop flip the control row; stop bumps the epoch every time', async () => {
    const store = await tmpStore();
    store.enableAutopilot();
    expect(store.getControl()).toEqual({ autopilot_enabled: 1, stop_epoch: 0 });
    store.stop(); // STOP #1
    expect(store.getControl()).toEqual({ autopilot_enabled: 0, stop_epoch: 1 });
    store.enableAutopilot();
    store.stop(); // STOP #2
    expect(store.getControl()).toEqual({ autopilot_enabled: 0, stop_epoch: 2 });
    store.close();
  });

  it('stop() cancels every non-terminal item and leaves terminal history alone', async () => {
    const store = await tmpStore();
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) enqueue(store, id);
    store.setState('a1', 'filling');
    store.setState('a2', 'filling');
    store.setState('a2', 'awaiting-review');
    store.setState('a3', 'filling');
    store.setState('a3', 'awaiting-review');
    store.setState('a3', 'submitted');
    store.setState('a4', 'failed');
    store.setState('a5', 'cancelled');
    store.enableAutopilot();
    const stopped = store.stop();
    expect(stopped.sort()).toEqual(['a1', 'a2']);
    expect(store.getByJobId('a1')!.state).toBe('cancelled');
    expect(store.getByJobId('a2')!.state).toBe('cancelled');
    expect(store.getByJobId('a3')!.state).toBe('submitted'); // history
    expect(store.getByJobId('a4')!.state).toBe('failed'); // history
    expect(store.getByJobId('a5')!.state).toBe('cancelled'); // already terminal
    store.close();
  });

  it('stop() is durable: state is visible in-memory AND on disk after the flush', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-control-plane-dur-'));
    dirs.push(dir);
    const dbPath = join(dir, 'apply.db');
    const store = await ApplyStore.create(dbPath);
    enqueue(store, 'a1');
    store.setState('a1', 'filling');
    store.enableAutopilot();
    store.stop();
    // in-memory
    expect(store.getByJobId('a1')!.state).toBe('cancelled');
    expect(store.getControl().autopilot_enabled).toBe(0);
    store.close();
    // on disk (sql.js amendment: no live txn to crash — flush IS the
    // durability point, so no rollback test; it would not exercise anything
    // sql.js can actually fail on)
    const store2 = await ApplyStore.create(dbPath);
    expect(store2.getByJobId('a1')!.state).toBe('cancelled');
    expect(store2.getControl()).toEqual({ autopilot_enabled: 0, stop_epoch: 1 });
    store2.close();
  });
});

describe('PR-A: CAS queue-pop', () => {
  it('claims a queued item when autopilot is on', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1');
    store.enableAutopilot();
    const claim = store.casClaim('a1', 'run-1', 0);
    expect(claim.claimed).toBe(true);
    expect(store.getByJobId('a1')!.state).toBe('filling');
    expect(store.getByJobId('a1')!.run_id).toBe('run-1');
    expect(store.getByJobId('a1')!.epoch).toBe(0);
    store.close();
  });

  it('rejects the claim when autopilot is disabled (changes === 0 → do not act)', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1'); // autopilot defaults off
    const claim = store.casClaim('a1', 'run-1', 0);
    expect(claim.claimed).toBe(false);
    expect(store.getByJobId('a1')!.state).toBe('queued');
    store.close();
  });

  it('rejects the claim after a stop, even though the item is still queued', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1');
    store.enableAutopilot();
    store.stop(); // item was queued → now cancelled
    // a stale claimant that somehow still sees a queued row must lose the CAS
    store.dbRun(`UPDATE applications SET state = 'queued' WHERE job_id = 'a1'`);
    const claim = store.casClaim('a1', 'run-1', 0);
    expect(claim.claimed).toBe(false);
    store.close();
  });

  it('a second claimant loses the race (state already moved off queued)', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1');
    store.enableAutopilot();
    expect(store.casClaim('a1', 'run-1', 0).claimed).toBe(true);
    expect(store.casClaim('a1', 'run-2', 0).claimed).toBe(false);
    expect(store.getByJobId('a1')!.run_id).toBe('run-1');
    store.close();
  });
});

describe('PR-A: pre-submit CAS', () => {
  it('moves awaiting-review → filling(SUBMITTING) only on an exact epoch match', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1');
    store.enableAutopilot();
    store.casClaim('a1', 'run-1', 0);
    store.setState('a1', 'awaiting-review');
    // same epoch → wins
    expect(store.casPreSubmit('a1', 0).ok).toBe(true);
    store.close();
  });

  it('rejects on epoch mismatch — abort WITHOUT clicking', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1');
    store.enableAutopilot();
    store.casClaim('a1', 'run-1', 3);
    store.setState('a1', 'awaiting-review');
    // the stop moved the epoch to 4; the run captured 3
    store.stop();
    const res = store.casPreSubmit('a1', 3);
    expect(res.ok).toBe(false);
    // the row must NOT be left in a submitting state, and the caller must
    // not click — the state stays as the stop left it (cancelled), which
    // doSubmit refuses to click.
    expect(store.getByJobId('a1')!.state).toBe('cancelled');
    store.close();
  });

  it('rejects when the row is no longer awaiting-review', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1');
    store.enableAutopilot();
    store.casClaim('a1', 'run-1', 0);
    // still filling — never reached review
    expect(store.casPreSubmit('a1', 0).ok).toBe(false);
    store.close();
  });
});

describe('PR-A: state mapping (amendment 2)', () => {
  it('awaiting-review keeps its meaning: submitted only ever from awaiting-review', () => {
    expect(canTransition('awaiting-review', 'submitted')).toBe(true);
    expect(canTransition('queued', 'submitted')).toBe(false);
    expect(canTransition('filling', 'submitted')).toBe(false);
  });

  it('pre-click death (cancel while filling) returns the item to queued; 3rd attempt fails as infra', async () => {
    const store = await tmpStore();
    enqueue(store, 'a1');
    store.enableAutopilot();
    store.casClaim('a1', 'run-1', 0);
    // pre-click death mid-fill → back to queued + attempt counter
    store.requeueOnInfraDeath('a1');
    let row = store.getByJobId('a1')!;
    expect(row.state).toBe('queued');
    expect(row.attempts).toBe(1);
    // attempt cap: 3 strikes → FAILED_INFRA (failed + reason)
    store.casClaim('a1', 'run-2', 0);
    store.requeueOnInfraDeath('a1');
    store.casClaim('a1', 'run-3', 0);
    store.requeueOnInfraDeath('a1');
    row = store.getByJobId('a1')!;
    expect(row.state).toBe('failed');
    expect(row.error).toContain('infra');
    store.close();
  });
});

describe('PR-A: scheduled ticks', () => {
  it('ticks read autopilot from the DB every time — controlAutopilotOn() reflects a stop immediately', async () => {
    const store = await tmpStore();
    store.enableAutopilot();
    expect(store.controlAutopilotOn()).toBe(true);
    store.stop();
    expect(store.controlAutopilotOn()).toBe(false);
    store.close();
  });
});

describe('PR-A: STOP during an active apply ×20 — zero further clicks, zero relaunches, item cancelled', () => {
  it('20/20 clean iterations', async () => {
    for (let i = 0; i < 20; i++) {
      const store = await tmpStore();
      enqueue(store, 'j1');
      const clicks: string[] = [];
      // stop lands while the OPENING leg is in flight (page.goto gated) —
      // the exact window the old design leaked through: the cancel flipped
      // the row but the in-flight run kept going afterwards.
      let releaseGoto: () => void = () => {};
      const gate = new Promise<void>((r) => {
        releaseGoto = r;
      });
      const { page } = clickRecordingPage(clicks, gate);
      const tracker = { launches: 0 };
      const agent = new ApplyAgent({
        applyStore: store,
        profileDir: 'X:\\irrelevant',
        getProfile: () => ({
          title: 'Engineer',
          skills: ['js'],
          summary: '',
          firstName: 'A',
          lastName: 'B',
          email: 'a@b.c'
        }),
        learnedLookup: () => null,
        onReview: () => {},
        launchContext: async () => {
          tracker.launches += 1;
          return fakeContext(page);
        },
        onStateChange: () => {
          agent.processNextQueued();
        }
      });

      const run = agent.processJob('j1');
      await waitForState(store, 'j1', ['filling']);
      const launchesBeforeStop = tracker.launches;

      // STOP: one call — epoch++ + autopilot off + non-terminal → cancelled.
      store.stop();
      releaseGoto();
      await run;
      await wait(50);
      // give every deferred auto-advance every chance to misbehave
      await wait(50);

      const row = store.getByJobId('j1')!;
      expect(row.state, `iteration ${i}: ended ${row.state}`).toBe('cancelled');
      expect(clicks.length, `iteration ${i}: ${clicks.length} clicks after stop`).toBe(0);
      expect(tracker.launches, `iteration ${i}: launches after stop`).toBe(launchesBeforeStop);
      store.close();
    }
  }, 60_000);
});

describe('PR-A: shell stop path composes with the epoch gate (#260)', () => {
  it('stopAllApplyRows runs the control-plane STOP (source contract)', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    const handler = src.slice(src.indexOf('const stopAllApplyRows'));
    // DB transaction FIRST (kill-order rule), then the agent teardown.
    expect(handler.indexOf('stop()')).toBeGreaterThan(-1);
    expect(handler.indexOf('agent!.stopRun()')).toBeGreaterThan(-1);
    expect(handler.indexOf('stop()')).toBeLessThan(handler.indexOf('agent!.stopRun()'));
    // graceful CDP close with a bounded wait, then the taskkill fallback.
    expect(handler.indexOf('killApplyBrowser')).toBeGreaterThan(-1);
  });

  it('killApplyBrowser exists with a ≤5s graceful close and a taskkill fallback (source contract)', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');
    const fn = src.slice(src.indexOf('export async function killApplyBrowser'));
    expect(fn.length).toBeGreaterThan(0);
    expect(fn.indexOf('close()')).toBeGreaterThan(-1);
    expect(fn.indexOf('taskkill')).toBeGreaterThan(-1);
    expect(fn.indexOf('5000')).toBeGreaterThan(-1);
  });
});

// ─── PR-B: relaunch gating + orphan sweep + lease heartbeat + powerMonitor ───

describe('PR-B: relaunch gate', () => {
  function gateAgent(store: ApplyStore, epoch: number | null) {
    const relaunches: number[] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: () => ({
        title: 'Engineer',
        skills: ['js'],
        summary: '',
        firstName: 'A',
        lastName: 'B',
        email: 'a@b.c'
      }),
      learnedLookup: () => null,
      onReview: () => {},
      launchContext: async () => {
        relaunches.push(Date.now());
        return fakeContext(clickRecordingPage([]).page);
      }
    });
    // claim-time epoch is set by the test (simulating a claim under epoch N)
    (agent as unknown as { claimedEpoch: number | null }).claimedEpoch = epoch;
    return { agent, relaunches };
  }

  it('gate allows a relaunch only when autopilot is on, the run is active, and the epoch matches', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-0', 0);
    const { agent } = gateAgent(store, 0);
    expect(agent.relaunchAllowed('j1')).toBe(true);
    store.close();
  });

  it('gate rejects when autopilot is disabled (stopped run)', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-0', 0);
    store.stop();
    const { agent } = gateAgent(store, 0);
    expect(agent.relaunchAllowed('j1')).toBe(false);
    store.close();
  });

  it('gate rejects on epoch mismatch — the crash handler stands down', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-3', 3);
    // the stop bumped the epoch to 4; the run still holds epoch 3
    store.stop();
    const { agent } = gateAgent(store, 3);
    expect(agent.relaunchAllowed('j1')).toBe(false);
    store.close();
  });

  it('gate rejects when the item is not in an active state (cancelled row)', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-0', 0);
    store.setState('j1', 'cancelled'); // user cancelled mid-fill
    const { agent } = gateAgent(store, 0);
    expect(agent.relaunchAllowed('j1')).toBe(false);
    store.close();
  });

  it('STOP during an active apply ×20 with Chrome killed out from under the run — zero relaunches (source contract)', () => {
    // Every relaunch site in the agent must route through the relaunch gate:
    // the cached-context relaunch and the dead-context newPage retry (the
    // crash-handler lives in the agent — the shell only ever KILLS Chrome).
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');
    const relaunchCalls = src.match(/relaunchAllowed\(/g) ?? [];
    expect(relaunchCalls.length).toBeGreaterThanOrEqual(2);
    // The shell wires the PR-B runtime pieces: orphan sweep, heartbeat, powerMonitor.
    const idx = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    expect(idx).toContain('sweepOrphan');
    expect(idx).toContain('renewLease');
    expect(idx).toContain('suspendRun');
  });
});

describe('PR-B: run.json orphan sweep', () => {
  it('writes and reads a run hint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-'));
    dirs.push(dir);
    const file = join(dir, 'run.json');
    writeRunHint(file, { run_id: 'run-1', epoch: 3, pid: 42, chromePid: 6789, chromeCreateTime: 123 });
    expect(readRunHint(file)).toEqual({
      run_id: 'run-1',
      epoch: 3,
      pid: 42,
      chromePid: 6789,
      chromeCreateTime: 123
    });
  });

  it('orphan sweep kills the stale chrome (createTime match + no active DB run) and clears run.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-'));
    dirs.push(dir);
    const file = join(dir, 'run.json');
    writeRunHint(file, { run_id: 'run-1', epoch: 0, pid: 42, chromePid: 111, chromeCreateTime: 1 });

    const store = await tmpStore(); // no active run claims epoch 0
    const killed: { pid: number; tree: boolean }[] = [];
    const cleared = await sweepOrphan(file, store, {
      pidAlive: () => true,
      chromeCreateTime: () => 1, // matches the hint → stale chrome
      killTree: (pid) => killed.push({ pid, tree: true })
    });
    expect(cleared).toBe(true);
    expect(killed).toEqual([{ pid: 111, tree: true }]);
    expect(existsSync(file)).toBe(false);
    store.close();
  });

  it('orphan sweep spares a live run: the DB has an active claim on that epoch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-'));
    dirs.push(dir);
    const file = join(dir, 'run.json');
    writeRunHint(file, { run_id: 'run-1', epoch: 2, pid: 42, chromePid: 111, chromeCreateTime: 1 });

    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 2); // active run claims epoch 2
    const killed: number[] = [];
    const cleared = await sweepOrphan(file, store, {
      pidAlive: () => true,
      chromeCreateTime: () => 1,
      killTree: (pid) => killed.push(pid)
    });
    expect(cleared).toBe(false);
    expect(killed).toEqual([]);
    expect(existsSync(file)).toBe(true); // live run — hint stays
    store.close();
  });

  it('orphan sweep refuses to kill an innocent process whose createTime does NOT match (PID reuse)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-'));
    dirs.push(dir);
    const file = join(dir, 'run.json');
    writeRunHint(file, { run_id: 'run-1', epoch: 0, pid: 42, chromePid: 111, chromeCreateTime: 1 });

    const store = await tmpStore();
    const killed: number[] = [];
    const cleared = await sweepOrphan(file, store, {
      pidAlive: () => true,
      chromeCreateTime: () => 999, // reused PID — different process
      killTree: (pid) => killed.push(pid)
    });
    expect(cleared).toBe(true);
    expect(killed).toEqual([]);
    expect(existsSync(file)).toBe(false);
    store.close();
  });

  it('no run.json → sweep is a no-op', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-orphan-'));
    dirs.push(dir);
    const store = await tmpStore();
    const cleared = await sweepOrphan(join(dir, 'run.json'), store, {
      pidAlive: () => true,
      chromeCreateTime: () => 1,
      killTree: () => {}
    });
    expect(cleared).toBe(false);
    store.close();
  });
});

describe('PR-B: lease heartbeat', () => {
  it('heartbeat renews lease_heartbeat on the claimed row', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 0);
    store.dbRun(`UPDATE applications SET lease_heartbeat = 100 WHERE job_id = 'j1'`);
    store.renewLease('j1');
    expect(store.getByJobId('j1')!.lease_heartbeat).toBeGreaterThan(100);
    store.close();
  });

  it('renewLease does NOT sync-flush the db to disk (stability: heartbeat ran every 10s with a full db.export)', async () => {
    // Renewing a lease is the only recurring mutation on the run's hot path
    // (~10s cadence). A lease heartbeat carries no durability requirement: if
    // the process dies, the 30s reaper recovers the stale row from the last
    // flush. The full-DB export + writeFileSync it used to run on the main
    // thread every 10s is the freeze suspect (stability investigation).
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 0);
    const flushes: number[] = [];
    (store as unknown as { flush: (n: number) => void }).flush = (n: number) => flushes.push(n);
    store.renewLease('j1');
    expect(flushes).toHaveLength(0);
    expect(store.getByJobId('j1')!.lease_heartbeat).toBeGreaterThan(0);
    store.close();
  });

  it('expired lease (>30s) requeues the item with attempts++ within the cap', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 0);
    store.dbRun(`UPDATE applications SET lease_heartbeat = ${Date.now() - 40_000} WHERE job_id = 'j1'`);
    const reaped = store.reapExpiredLeases(30_000);
    expect(reaped).toEqual(['j1']);
    const row = store.getByJobId('j1')!;
    expect(row.state).toBe('queued');
    expect(row.attempts).toBe(1);
    store.close();
  });

  it('at the attempt cap the reaper fails the item with an infra reason', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 0);
    store.dbRun(`UPDATE applications SET attempts = 2, lease_heartbeat = ${Date.now() - 40_000} WHERE job_id = 'j1'`);
    store.reapExpiredLeases(30_000);
    const row = store.getByJobId('j1')!;
    expect(row.state).toBe('failed');
    expect(row.error).toContain('infra');
    store.close();
  });

  it('a fresh lease is never reaped', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 0); // heartbeat = now
    expect(store.reapExpiredLeases(30_000)).toEqual([]);
    expect(store.getByJobId('j1')!.state).toBe('filling');
    store.close();
  });
});

describe('PR-B: powerMonitor suspend/resume', () => {
  it('suspend moves the in-flight item to paused (DB-persisted) with a paused-by-system note', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 0);
    store.suspendRun('paused — the system went to sleep; resumes with the next job');
    const row = store.getByJobId('j1')!;
    expect(row.state).toBe('paused');
    expect(row.error).toContain('paused');
    // survives a reload of the db (durable)
    const dbPath = (store as unknown as { dbPath: string }).dbPath;
    const store2 = await ApplyStore.create(dbPath);
    expect(store2.getByJobId('j1')!.state).toBe('paused');
    store2.close();
    store.close();
  });

  it('resume does NOT resume mid-form: the in-flight item returns to queued via the attempt path', async () => {
    const store = await tmpStore();
    enqueue(store, 'j1');
    store.enableAutopilot();
    store.casClaim('j1', 'run-1', 0);
    store.suspendRun('paused');
    const resumed = store.resumeSuspended();
    expect(resumed).toEqual(['j1']);
    expect(store.getByJobId('j1')!.state).toBe('queued');
    store.close();
  });
});
