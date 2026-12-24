import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Issue #283 D4 — fresh search rows show no "Queued"/"Don't apply" chips and
 * the JobsModal footer says "0 queued" until a run starts.
 *
 * Guide §3 / V14-1 (approve-inverted queue): every fetched job is queued by
 * DEFAULT — the queue state must exist the moment results land, not at
 * plan/run start. Today the `jobs:approve` handler persists the approval and
 * stops; the apply queue only fills later (enqueueApprovalsIntoQueue inside
 * buildCurrentPlan/startApplyRun), so getApplyQueue after a search returns
 * rows without the new jobs — no chips, "0 queued".
 *
 * Contract: `jobs:approve` enqueues the approved job into the apply store
 * (idempotent per job_id, same mechanics as the panel) AND broadcasts
 * 'apply:queue' — the same pattern every other queue mutation uses. The
 * renderer then shows chips + footer immediately (its flow — approveJob per
 * result, then getApplyQueue — already pins this).
 *
 * Fresh-sweep results never reach jobs:approve (App skips autoEnqueueJobs for
 * fresh sweeps), so #273's "nothing queued" presentation is untouched.
 */
describe('issue #283 D4 — jobs:approve queues the job immediately', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const handler = src.slice(src.indexOf("ipcMain.handle('jobs:approve'"), src.indexOf("ipcMain.handle('jobs:approvals'"));

  it('the jobs:approve handler exists and validates before persisting', () => {
    expect(handler).toContain('validateApprovalJob(job)');
    expect(handler).toContain('approvals!.approve(');
  });

  it('enqueues the approved job into the apply store (queued by default, immediately)', () => {
    expect(handler).toContain('applyStore!.enqueue(');
    // the enqueue carries the validated payload (fitScore flows to the queue)
    expect(handler).toMatch(/enqueue\(\{[\s\S]*?id: safe\.id/);
  });

  it("broadcasts 'apply:queue' so every surface reflects the new rows at once", () => {
    // #419: broadcasts go through safeSend (crash-safe) instead of raw
    // win.webContents.send — pin the channel, not the transport literal.
    expect(handler).toMatch(/safeSend\([\s\S]{0,80}'apply:queue'/);
    expect(handler).toContain('applyStore!.list()');
  });
});
